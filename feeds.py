"""Editable RSS catalogue; unavailable publishers remain visible in source status."""

from dataclasses import dataclass
import os
from urllib.parse import urlencode


@dataclass(frozen=True)
class Feed:
    id: str
    name: str
    url: str
    region: str
    enabled: bool = True
    note: str = ""
    publisher_domain: str = ""
    via_google: bool = False
    fallback_url: str = ""
    tab: bool = True
    managed: bool = False


def get_feeds():
    # Aggregator delivery is explicit; a configured direct Reuters feed wins.
    def google(query):
        return "https://news.google.com/rss/search?" + urlencode(
            {"q": query, "hl": "en-US", "gl": "US", "ceid": "US:en"})
    reuters = os.getenv("REUTERS_RSS_URL", "").strip()
    reuters_google = google("site:reuters.com/business when:7d")
    moneycontrol_google = google("site:moneycontrol.com/news/business when:7d")
    return [
        Feed("reuters", "Reuters Business" if reuters else "Reuters Business (via Google News)",
             reuters or reuters_google, "Macro", publisher_domain="reuters.com",
             via_google=not bool(reuters), fallback_url=reuters_google if reuters else ""),
        Feed("cnbc", "CNBC Markets", "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=20910258", "US"),
        Feed("et", "Economic Times Markets", "https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms", "India"),
        Feed("moneycontrol", "Moneycontrol", "https://www.moneycontrol.com/rss/marketreports.xml", "India",
             publisher_domain="moneycontrol.com", fallback_url=moneycontrol_google),
        Feed("mint", "Livemint Markets", "https://www.livemint.com/rss/markets", "India"),
        Feed("yahoo", "Yahoo Finance", "https://feeds.finance.yahoo.com/rss/2.0/headline?s=AAPL,MSFT,NVDA,AMZN,GOOGL,META,TSLA&region=US&lang=en-US", "US"),
        Feed("nikkei", "Nikkei Asia", "https://asia.nikkei.com/rss/feed/nar", "Asia"),
        Feed("axios", "Axios", "https://api.axios.com/feed/", "US",
             publisher_domain="axios.com", fallback_url=google("site:axios.com (business OR markets OR economy OR finance) when:7d")),
        Feed("guardian", "The Guardian Business", "https://www.theguardian.com/business/rss", "Europe"),
        Feed("bbc", "BBC Business", "https://feeds.bbci.co.uk/news/business/rss.xml", "Europe"),
        Feed("fed", "Federal Reserve", "https://www.federalreserve.gov/feeds/press_all.xml", "US"),
        Feed("investing", "Investing.com", "https://www.investing.com/rss/news_25.rss", "Macro"),
    ]
