"""Offline provider, parser, API and failure-recovery tests using controlled data."""

import json
import os
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from unittest.mock import Mock, patch

import pandas as pd
from app import create_app
from feeds import Feed
from providers.base import INSTRUMENTS
from providers.fyers_provider import FyersProvider
from providers.yfinance_provider import YFinanceProvider
from services.cache import MemoryTTLCache
from services.common import CachedService, now_iso
from services.events import parse_calendar, upcoming
from services.http import BoundedSession
from services.news import NewsService, deduplicate, parse_feed, plain_text, region_for, safe_url
from services.quotes import QuotesService
from services.summary import SummaryService


def rss(title="Nifty rallies", link="https://example.com/story"):
    stamp = datetime.now(timezone.utc).strftime("%a, %d %b %Y %H:%M:%S GMT")
    return f"""<?xml version="1.0"?><rss version="2.0"><channel><title>Test</title>
    <link>https://example.com</link><description>Fixture</description>
    <item><title>{title}</title><link>{link}</link><pubDate>{stamp}</pubDate>
    <description><![CDATA[<script>alert(1)</script><p>Short <b>market</b> update. Investors watched quarterly earnings closely.</p>]]></description>
    </item></channel></rss>""".encode()


class NewsTests(unittest.TestCase):
    def test_region_rules(self):
        examples = {"Sensex and RBI": "India", "Hang Seng and PBoC": "Asia",
                    "Israel elections": "Asia", "JetBlue shares surge": "US",
                    "DAX follows ECB": "Europe", "S&P leads Wall Street": "US",
                    "Gold and inflation": "Macro"}
        for text, expected in examples.items():
            self.assertEqual(region_for(text), expected)

    def test_html_and_summary_bounds(self):
        self.assertEqual(plain_text("<script>bad</script><p>A &amp; B</p>"), "A & B")
        self.assertEqual(plain_text("Text&amp;nbsp;"), "Text")
        text = plain_text("word " * 100)
        self.assertLessEqual(len(text), 241)
        self.assertLessEqual(len(text.split()), 38)

    def test_unsafe_links(self):
        for url in ("javascript:alert(1)", "//evil.com", "data:text/html,x", "https://user:pass@example.com"):
            self.assertIsNone(safe_url(url))
        self.assertEqual(safe_url("https://example.com"), "https://example.com")

    def test_parse_rss(self):
        items = parse_feed(rss(), Feed("test", "Test", "https://example.com/rss", "US"))
        self.assertEqual(items[0]["region"], "India")
        self.assertEqual(items[0]["summary"], "Short market update. Investors watched quarterly earnings closely.")
        self.assertTrue(items[0]["published_at"].endswith("+00:00"))

    def test_invalid_feed_and_unsafe_item(self):
        with self.assertRaises(ValueError):
            parse_feed(b"<html>Forbidden</html>", Feed("x", "X", "", "US"))
        with self.assertRaises(ValueError):
            parse_feed(rss(link="javascript:alert(1)"), Feed("x", "X", "", "US"))

    def test_duplicate_similarity_preserves_different_numbers(self):
        items = [
            {"headline": "Markets rally 10 percent on earnings", "url": "https://a.com/1"},
            {"headline": "Markets rally 10 percent on earnings!", "url": "https://b.com/2"},
            {"headline": "Markets rally 20 percent on earnings", "url": "https://c.com/3"},
            {"headline": "Other story", "url": "https://a.com/1?utm_source=x"},
        ]
        self.assertEqual(len(deduplicate(items)), 2)

    def test_partial_feed_failure_and_filter(self):
        feeds = [Feed("good", "Good", "https://good.test/rss", "India"),
                 Feed("bad", "Bad", "https://bad.test/rss", "US")]
        cache = MemoryTTLCache()
        service = NewsService(cache, feeds=feeds)
        def fetch(url, **kwargs):
            if "bad.test" in url:
                raise OSError("offline")
            return rss()
        with patch("services.news.fetch", side_effect=fetch) as mock:
            value = service.filtered("India", "Nifty", 1)
            self.assertEqual(value["status"], "degraded")
            self.assertEqual(value["total"], 1)
            self.assertEqual(len(value["sources"]), 2)
            self.assertEqual(service.filtered("Europe")["total"], 0)
            self.assertEqual(mock.call_count, 2)  # Filters reuse the aggregate cache.

    def test_retained_headlines_keep_original_success_timestamp(self):
        feed = Feed("test", "Test", "https://test.test/rss", "India")
        clock = [0]
        service = NewsService(MemoryTTLCache(clock=lambda: clock[0]), ttl=1, feeds=[feed])
        with patch("services.news.fetch", return_value=rss()):
            original = service.snapshot()
        clock[0] = 2
        with patch("services.news.fetch", side_effect=OSError("offline")):
            fallback = service.snapshot()
        self.assertTrue(fallback["items"][0]["stale"])
        self.assertEqual(original["updated_at"], fallback["updated_at"])


class QuoteTests(unittest.TestCase):
    def setUp(self):
        external=patch("providers.nseix_provider.fetch", side_effect=OSError("Offline test"))
        external.start();self.addCleanup(external.stop)

    @patch("providers.yfinance_provider.yf.Ticker")
    def test_datetime_metadata_and_change(self, ticker):
        current = datetime.now(timezone.utc)
        obj = ticker.return_value
        obj.history.return_value = pd.DataFrame({"Close": [110.0]})
        obj.get_history_metadata.return_value = {
            "regularMarketPrice": 110, "regularMarketTime": current,
            "previousClose": 100,
            "currentTradingPeriod": {"regular": {"start": current - timedelta(hours=1), "end": current + timedelta(hours=1)}},
        }
        value = YFinanceProvider().quote(INSTRUMENTS[0])
        self.assertEqual(value["change_percent"], 10)
        self.assertEqual(value["market_state"], "open")
        self.assertTrue(value["session_close"].endswith("+00:00"))
        self.assertEqual(obj.history.call_args.kwargs["timeout"], 8)

    @patch("providers.yfinance_provider.yf.Ticker")
    def test_missing_previous_close_does_not_invent_change(self, ticker):
        ticker.return_value.history.return_value = pd.DataFrame()
        ticker.return_value.get_history_metadata.return_value = {
            "regularMarketPrice": 25, "regularMarketTime": datetime.now(timezone.utc).timestamp()}
        value = YFinanceProvider().quote(INSTRUMENTS[0])
        self.assertIsNone(value["change_percent"])

    @patch("providers.fyers_provider.fetch")
    def test_fyers_mapping_and_auth(self, fetch):
        fetch.return_value = json.dumps({"s": "ok", "d": [{
            "n": "NSE:NIFTY50-INDEX", "s": "ok",
            "v": {"lp": 22000, "prev_close_price": 20000, "tt": 1793100000}}]}).encode()
        value = FyersProvider("test-id", "test-token").quote(INSTRUMENTS[9])
        self.assertEqual(value["change_percent"], 10)
        self.assertEqual(value["provider"], "fyers")
        self.assertEqual(fetch.call_args.kwargs["headers"]["Authorization"], "test-id:test-token")

    def test_partial_quotes_and_stale_fallback(self):
        clock = [0]
        cache = MemoryTTLCache(clock=lambda: clock[0])
        provider = Mock(name="provider")
        provider.name = "test"
        def quote(instrument):
            if instrument.id != "sp500":
                raise OSError()
            return {**instrument.metadata(), "price": 100, "status": "ok", "stale": False,
                    "provider": "test", "fetched_at": now_iso()}
        provider.quote.side_effect = quote
        service = QuotesService(cache, provider, ttl=1)
        first = service.snapshot()
        self.assertEqual(first["status"], "degraded")
        self.assertEqual(len(first["quotes"]), 19)
        clock[0] = 2
        provider.quote.side_effect = OSError()
        second = service.snapshot()
        self.assertTrue(second["quotes"][0]["stale"])
        self.assertEqual(first["updated_at"], second["updated_at"])

    def test_no_fabricated_prices_when_all_fail(self):
        provider = Mock(); provider.name = "test"; provider.quote.side_effect = OSError()
        value = QuotesService(MemoryTTLCache(), provider).snapshot()
        self.assertEqual(value["status"], "unavailable")
        self.assertTrue(all(q["price"] is None for q in value["quotes"]))


class CalendarTests(unittest.TestCase):
    def test_fed_cross_month_decision_day(self):
        html = b'<h4>2027 FOMC Meetings</h4><div class="fomc-meeting"><div class="fomc-meeting__month">Jan/Feb</div><div class="fomc-meeting__date">31-1*</div></div>'
        self.assertEqual(parse_calendar("Fed", html)[0]["date"], "2027-02-01")

    def test_ecb_selects_only_day_two(self):
        html = b'<dl><dt>28/10/2026</dt><dd>monetary policy Day 1</dd><dt>29/10/2026</dt><dd>monetary policy Day 2</dd><dt>25/11/2026</dt><dd>non-monetary policy meeting</dd></dl>'
        self.assertEqual(len(parse_calendar("ECB", html)), 1)
        self.assertEqual(parse_calendar("ECB", html)[0]["date"], "2026-10-29")

    def test_boj_ignores_opinions_and_pdf_numbers(self):
        html = b'<table><caption>Table : 2026</caption><tbody><tr><td>Oct. 29 (Thurs.), 30 (Fri.) [PDF 200KB]</td><td>Nov. 10 (Tues.)</td></tr></tbody></table>'
        self.assertEqual(parse_calendar("BoJ", html)[0]["date"], "2026-10-30")

    def test_rbi_schedule(self):
        html = b'<h1>Meeting Schedule of the Monetary Policy Committee</h1><p>December 2, 3 and 4, 2026</p><p>February 3, 4 and 5, 2027</p>'
        self.assertEqual([e["date"] for e in parse_calendar("RBI", html)], ["2026-12-04", "2027-02-05"])

    def test_date_filter_does_not_shift_all_day_events(self):
        event = {"id": "x", "date": "2026-10-27", "timezone": "Asia/Kolkata", "title": "X"}
        self.assertEqual(len(upcoming([event], date(2026, 10, 27))), 1)
        self.assertEqual(upcoming([event], date(2026, 10, 28)), [])


class ServiceInfrastructureTests(unittest.TestCase):
    def test_concurrent_refresh_is_coalesced(self):
        class Service(CachedService):
            calls = 0
            def load(self, old):
                self.calls += 1
                time.sleep(0.02)
                return {"status": "ok", "items": []}
        service = Service(MemoryTTLCache(), "test", 60)
        with ThreadPoolExecutor(max_workers=10) as pool:
            list(pool.map(lambda _: service.snapshot(), range(10)))
        self.assertEqual(service.calls, 1)

    def test_http_timeout_enforced_and_body_captured(self):
        def response(_self, method, url, **kwargs):
            self.assertEqual(kwargs["timeout"], 8)
            kwargs["content_callback"](b"hello")
            return Mock(status_code=200)
        with patch("curl_cffi.requests.Session.request", new=response):
            session = BoundedSession(20)
            self.assertEqual(session.get("https://example.com", timeout=100).content, b"hello")

    def test_disabled_gemini_never_fetches(self):
        news = Mock()
        summary = SummaryService(MemoryTTLCache(), news, {"GEMINI_ENABLED": False})
        self.assertEqual(summary.snapshot()["status"], "disabled")
        news.snapshot.assert_not_called()

    @patch("services.summary.fetch")
    def test_gemini_is_daily_cached(self, fetch):
        news = Mock()
        news.snapshot.return_value = {"items": [{"headline": "Markets higher", "region": "US", "source": "Test",
            "published_at": now_iso(), "stale": False, "url": "https://example.com"}]}
        fetch.return_value = json.dumps({"candidates": [{"content": {"parts": [{"text": "A brief digest."}]}}]}).encode()
        config = {"GEMINI_ENABLED": True, "GEMINI_MODEL": "test-model", "GEMINI_API_KEY": "test-key", "EXTERNAL_TIMEOUT_SECONDS": 8}
        service = SummaryService(MemoryTTLCache(), news, config)
        self.assertEqual(service.snapshot()["text"], "A brief digest.")
        service.snapshot()
        self.assertEqual(fetch.call_count, 1)


class ApiTests(unittest.TestCase):
    def setUp(self):
        with patch.dict(os.environ, {}, clear=True):
            self.app = create_app({"TESTING": True})
        self.client = self.app.test_client()

    def test_validation_happens_before_external_calls(self):
        for query in ("region=moon", "limit=0", "limit=201", "limit=abc", "q=" + "x" * 121):
            response = self.client.get("/api/news?" + query)
            self.assertEqual(response.status_code, 400)
            self.assertIn("message", response.json["error"])

    def test_quotes_unavailable_status(self):
        cache = self.app.extensions["market_cache"]
        cache.set("quotes", {"status": "unavailable", "quotes": [], "updated_at": None}, 60)
        self.assertEqual(self.client.get("/api/quotes").status_code, 503)
        self.assertEqual(self.client.get("/api/health").json["status"], "degraded")

    def test_html_assets_and_summary(self):
        response = self.client.get("/")
        self.assertEqual(response.status_code, 200)
        self.assertIn(b"Global indices", response.data)
        self.assertNotIn(b'id="summary-panel"', response.data)
        for path in ("/static/js/app.js", "/static/css/app.css"):
            with self.client.get(path) as asset:
                self.assertEqual(asset.status_code, 200)
        self.assertEqual(self.client.get("/api/summary").json["status"], "disabled")
        self.assertIn("script-src 'self'", response.headers["Content-Security-Policy"])


if __name__ == "__main__":
    unittest.main()

