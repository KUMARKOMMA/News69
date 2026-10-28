"""Official calendar parsers, dated fallback schedules, and earnings estimates."""

import json
import logging
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from bs4 import BeautifulSoup

from services.common import CachedService, now_iso, recent
from services.http import fetch

log = logging.getLogger(__name__)
BANKS = {
    "Fed": ("US", "America/New_York", "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm"),
    "ECB": ("Europe", "Europe/Berlin", "https://www.ecb.europa.eu/press/calendars/mgcgc/html/index.en.html"),
    "BoJ": ("Asia", "Asia/Tokyo", "https://www.boj.or.jp/en/mopo/mpmsche_minu/index.htm"),
    "RBI": ("India", "Asia/Kolkata", "https://www.rbi.org.in/scripts/BS_PressReleaseDisplay.aspx?prid=62422"),
}
MONTHS = {month: number for number, month in enumerate(
    ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"), 1)}


def bank_event(bank, day):
    region, timezone, url = BANKS[bank]
    return {"id": f"{bank}-{day}", "title": f"{bank} policy decision", "kind": "central_bank",
            "region": region, "date": day.isoformat(), "starts_at": None, "timezone": timezone,
            "source": bank, "source_url": url, "status": "scheduled",
            "verified_at": now_iso(), "note": "Decision day; exact release time not specified here. Schedule may change."}


def parse_calendar(bank, raw):
    soup = BeautifulSoup(raw, "html.parser")
    days = set()
    if bank == "Fed":
        for row in soup.select(".fomc-meeting"):
            heading = row.find_previous(re.compile("^h[234]$"))
            year = re.search(r"(20\d\d) FOMC", heading.get_text() if heading else "")
            month, day = row.select_one(".fomc-meeting__month"), row.select_one(".fomc-meeting__date")
            if year and month and day:
                months = month.get_text(strip=True).split("/")
                numbers = re.findall(r"\d+", day.get_text())
                if numbers:
                    days.add(date(int(year[1]), MONTHS[months[-1].strip()[:3].lower()], int(numbers[-1])))
    elif bank == "ECB":
        for term in soup.select("dt"):
            definition = term.find_next_sibling("dd")
            if definition and "monetary policy" in definition.get_text() and "Day 2" in definition.get_text():
                days.add(datetime.strptime(term.get_text(strip=True), "%d/%m/%Y").date())
    elif bank == "BoJ":
        for table in soup.select("table"):
            caption = table.find("caption")
            year = re.search(r"20\d\d", caption.get_text() if caption else "")
            if not year:
                continue
            for row in table.select("tbody tr"):
                cell = row.find("td")
                if not cell:
                    continue
                text = re.sub(r"\[.*?\]", "", cell.get_text(" ", strip=True))
                month = re.match(r"([A-Za-z]+)", text)
                numbers = re.findall(r"\b(\d{1,2})\b", text)
                if month and numbers:
                    days.add(date(int(year[0]), MONTHS[month[1][:3].lower()], int(numbers[-1])))
    elif bank == "RBI":
        text = soup.get_text(" ", strip=True)
        if "Meeting Schedule" not in text or "Monetary Policy Committee" not in text:
            raise ValueError("RBI schedule not present")
        pattern = r"\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+([\d,\s]+(?:and\s+\d+)?)\s*,?\s*(20\d{2})"
        for match in re.finditer(pattern, text):
            numbers = re.findall(r"\d+", match[2])
            if numbers:
                days.add(date(int(match[3]), MONTHS[match[1][:3].lower()], int(numbers[-1])))
    if not days:
        raise ValueError("Calendar format changed or no dates returned")
    return [bank_event(bank, day) for day in sorted(days)]


def upcoming(events, today=None):
    result = []
    for event in events:
        local_today = today or datetime.now(ZoneInfo(event["timezone"])).date()
        day = date.fromisoformat(event["date"])
        if local_today <= day <= local_today + timedelta(days=366):
            result.append(event)
    return sorted({event["id"]: event for event in result}.values(), key=lambda e: (e["date"], e["title"]))


def parse_india_earnings(payload):
    """Only financial-results board notices count as scheduled Indian results."""
    if not isinstance(payload, list):
        raise ValueError("NSE board meetings response is not a list")
    events = []
    for row in payload[:5000]:
        if "financial result" not in str(row.get("bm_purpose", "")).lower():
            continue
        try:
            day = datetime.strptime(row["bm_date"], "%d-%b-%Y").date()
            symbol = str(row["bm_symbol"])
        except (KeyError, ValueError, TypeError):
            continue
        events.append({
            "id": f"earnings-India-{symbol}-{day}", "title": f"{symbol} financial results",
            "kind": "earnings", "region": "India", "date": day.isoformat(),
            "starts_at": None, "timezone": "Asia/Kolkata", "source": "NSE India",
            "source_url": "https://www.nseindia.com/companies-listing/corporate-filings-board-meetings",
            "status": "scheduled", "verified_at": now_iso(),
            "note": "Company board meeting to consider financial results; release time is not confirmed.",
        })
    if not events:
        raise ValueError("No financial-results notices returned by NSE")
    return events


class EventsService(CachedService):
    def __init__(self, cache, provider, ttl=3600, timeout=8, symbols=()):
        super().__init__(cache, "events", ttl)
        self.provider, self.timeout, self.symbols = provider, timeout, symbols
        path = Path(__file__).resolve().parent.parent / "data" / "calendar_snapshot.json"
        self.fallback = json.loads(path.read_text(encoding="utf-8"))["events"]

    def load(self, old):
        def bank_load(bank):
            try:
                items = parse_calendar(bank, fetch(BANKS[bank][2], timeout=self.timeout))
                return items, {"name": bank, "status": "ok", "checked_at": now_iso()}
            except Exception as error:
                log.warning("Calendar unavailable: %s (%s)", bank, type(error).__name__)
                saved = [e for e in (old or {}).get("events", []) if e.get("source") == bank
                         and recent(e.get("verified_at"), 7 * 86400)]
                items = saved or [e for e in self.fallback if e["id"].startswith(bank + "-")]
                items = [{**e, "status": "snapshot",
                          "note": "Saved schedule; live source unavailable. Check the linked source."} for e in items]
                return items, {"name": bank, "status": "unavailable", "checked_at": now_iso(),
                               "note": "Showing dated saved schedule" if items else "No schedule available"}

        def earnings_load(symbol):
            try:
                return self.provider.earnings(symbol), {"name": symbol + " earnings", "status": "ok", "checked_at": now_iso()}
            except Exception:
                saved = [e for e in (old or {}).get("events", []) if e["id"].startswith(f"earnings-{symbol}-")
                         and recent(e.get("verified_at"), 86400)]
                return [{**e, "status": "stale"} for e in saved], {
                    "name": symbol + " earnings", "status": "unavailable", "checked_at": now_iso()}

        def india_load():
            try:
                raw = fetch("https://www.nseindia.com/api/corporate-board-meetings?index=equities", timeout=self.timeout)
                items = parse_india_earnings(json.loads(raw))
                return items, {"name": "India earnings (NSE)", "status": "ok", "checked_at": now_iso()}
            except Exception as error:
                log.warning("India earnings unavailable (%s)", type(error).__name__)
                saved = [{**e, "status": "stale"} for e in (old or {}).get("events", [])
                         if e.get("kind") == "earnings" and e.get("region") == "India"
                         and recent(e.get("verified_at"), 86400)]
                return saved, {"name": "India earnings (NSE)", "status": "unavailable", "checked_at": now_iso()}

        with ThreadPoolExecutor(max_workers=6) as pool:
            jobs = [pool.submit(bank_load, bank) for bank in BANKS]
            jobs += [pool.submit(earnings_load, symbol) for symbol in self.symbols]
            jobs.append(pool.submit(india_load))
            results = [job.result() for job in jobs]
        events = upcoming([item for batch, _ in results for item in batch])
        sources = [source for _, source in results]
        good = sum(s["status"] == "ok" for s in sources)
        return {"events": events, "sources": sources,
                "updated_at": now_iso() if good else (old or {}).get("updated_at"),
                "status": "ok" if good == len(sources) else "degraded" if events else "unavailable"}

    def snapshot(self):
        result = super().snapshot()
        # Date rollover must not expose past events while the hourly cache is fresh.
        result["events"] = upcoming(result["events"])
        return result
