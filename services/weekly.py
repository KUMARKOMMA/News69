"""Previous calendar week's source-linked headlines and measured close changes."""

import logging
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode, urlsplit
from zoneinfo import ZoneInfo

import feedparser
from feeds import Feed
from providers.base import INSTRUMENTS
from services.common import CachedService, now_iso, recent
from services.http import fetch
from services.news import deduplicate, parse_feed, safe_url

log = logging.getLogger(__name__)
PUBLISHERS = {
    "reuters.com": ("Reuters", "Macro"), "cnbc.com": ("CNBC", "US"),
    "economictimes.indiatimes.com": ("Economic Times", "India"),
    "moneycontrol.com": ("Moneycontrol", "India"), "livemint.com": ("Livemint", "India"),
    "finance.yahoo.com": ("Yahoo Finance", "US"), "asia.nikkei.com": ("Nikkei Asia", "Asia"),
    "investing.com": ("Investing.com", "Macro"),
}
TOPICS = {
    "US": '"Federal Reserve" OR "Wall Street" OR "S&P 500" OR Nasdaq',
    "Europe": 'ECB OR "European stocks" OR FTSE OR DAX',
    "Asia": '"Bank of Japan" OR "China stocks" OR Nikkei OR "Hang Seng"',
    "India": 'Nifty OR Sensex OR RBI OR "India stocks"',
    "Macro": '"oil prices" OR "gold prices" OR inflation OR "interest rates"',
}


def week_bounds(today=None):
    """Previous completed Monday–Sunday, anchored to Asia/Kolkata's date."""
    today = today or datetime.now(ZoneInfo("Asia/Kolkata")).date()
    this_monday = today - timedelta(days=today.weekday())
    return this_monday - timedelta(days=7), this_monday


def major_headlines(items, limit=20):
    """Transparent keyword selection with regional balance, not an editorial wire."""
    def score(item):
        return len(re.findall(r"\b(fed|ecb|rbi|boj|inflation|rates|earnings|tariff|gdp|oil|gold|nifty|sensex|nasdaq|stocks|markets|bank|jobs|payrolls)\b", item["headline"], re.I))
    ranked = sorted(deduplicate(sorted(items, key=lambda x: x["published_at"] or "", reverse=True)),
                    key=lambda x: (score(x), x["published_at"] or ""), reverse=True)
    selected, counts = [], {}
    for item in ranked:
        region = item["region"]
        if counts.get(region, 0) < 4:
            selected.append(item)
            counts[region] = counts.get(region, 0) + 1
        if len(selected) >= limit:
            break
    return selected


class WeeklyService(CachedService):
    def __init__(self, cache, provider, timeout=8):
        super().__init__(cache, "weekly", 3600)
        self.provider, self.timeout = provider, timeout

    def snapshot(self):
        start, _ = week_bounds()
        cached = self.cache.get(self.key, allow_stale=True)
        if cached and cached.get("period_start") != start.isoformat():
            self.cache.delete(self.key)
        return super().snapshot()

    def load(self, old):
        start, end = week_bounds()
        same_period = old and old.get("period_start") == start.isoformat()
        prior_quotes = {x["id"]: x for x in old.get("markets", [])} if same_period else {}
        zone = ZoneInfo("Asia/Kolkata")
        after = datetime.combine(start, datetime.min.time(), zone).astimezone(timezone.utc)
        before = datetime.combine(end, datetime.min.time(), zone).astimezone(timezone.utc)

        def market(instrument):
            try:
                return self.provider.weekly(instrument, start, end)
            except Exception as error:
                log.warning("Weekly market unavailable: %s (%s)", instrument.id, type(error).__name__)
                saved = prior_quotes.get(instrument.id)
                if saved and saved.get("end_close") is not None and recent(saved.get("fetched_at"), 86400):
                    return {**saved, "status": "stale", "stale": True}
                return {**instrument.metadata(), "status": "unavailable", "stale": False,
                        "change_percent": None, "start_close": None, "end_close": None}

        def headlines(region):
            query = f'({TOPICS[region]}) after:{start.isoformat()} before:{end.isoformat()}'
            url = "https://news.google.com/rss/search?" + urlencode({"q": query, "hl": "en-US", "gl": "US", "ceid": "US:en"})
            try:
                raw = fetch(url, timeout=self.timeout)
                # Enforce the publisher allowlist using feed source metadata.
                parsed = feedparser.parse(raw)
                domains = set()
                for entry in parsed.get("entries", [])[:60]:
                    source = safe_url(entry.get("source", {}).get("href"))
                    host = urlsplit(source).hostname if source else ""
                    for domain in PUBLISHERS:
                        if host == domain or host.endswith("." + domain):
                            domains.add(domain)
                items = []
                for domain in sorted(domains):
                    name, fallback = PUBLISHERS[domain]
                    feed = Feed("weekly-" + domain, name + " (via Google News)", url, fallback,
                                publisher_domain=domain, via_google=True)
                    try:
                        items.extend(parse_feed(raw, feed, published_after=after, published_before=before))
                    except ValueError:
                        continue
                if not items:
                    raise ValueError("No dated, allowed-publisher stories in the selected week")
                return items, {"name": region + " weekly headlines", "status": "ok", "checked_at": now_iso()}
            except Exception as error:
                log.warning("Weekly headlines unavailable: %s (%s)", region, type(error).__name__)
                return [], {"name": region + " weekly headlines", "status": "unavailable", "checked_at": now_iso()}

        with ThreadPoolExecutor(max_workers=6) as pool:
            jobs = [pool.submit(market, i) for i in INSTRUMENTS if i.id != 'giftnifty']
            news_jobs = [pool.submit(headlines, region) for region in TOPICS]
            markets = [job.result() for job in jobs]
            news_results = [job.result() for job in news_jobs]
        sources = [source for _, source in news_results]
        items = major_headlines([x for batch, _ in news_results for x in batch])
        headlines_updated_at = now_iso() if items else (old or {}).get("headlines_updated_at")
        if not items and same_period and recent(headlines_updated_at, 86400):
            items = [{**x, "stale": True} for x in old.get("items", [])]
        market_good = sum(x["status"] == "ok" for x in markets)
        any_data = bool(items) or any(x.get("end_close") is not None for x in markets)
        good = market_good == len(markets) and all(x["status"] == "ok" for x in sources)
        return {"status": "ok" if good else "degraded" if any_data else "unavailable",
                "period_start": start.isoformat(), "period_end": (end - timedelta(days=1)).isoformat(),
                "news_timezone": "Asia/Kolkata", "markets": markets, "items": items,
                "headlines_updated_at": headlines_updated_at,
                "sources": [{"name": "Yahoo Finance weekly closing prices", "status": "ok" if market_good == len(markets) else "degraded"}, *sources],
                "updated_at": now_iso() if market_good or any(x["status"] == "ok" for x in sources) else (old or {}).get("updated_at"),
                "methodology": "Previous completed Mon–Sun. News timestamps use Asia/Kolkata. Price changes compare the last available close before Monday to the last available close within that week, in each market's local calendar. Futures may be affected by contract rolls. Headlines are selected by market keywords; co-occurrence is not proof of causation."}

