"""Publisher checks and explicit aggregator fallback regression tests."""
import unittest
from unittest.mock import patch
from feeds import Feed, get_feeds
from services.news import NewsService, parse_feed
from services.cache import MemoryTTLCache
from test_services import rss


def google_rss(domain):
    return rss().replace(b'</item>', ('<source url="https://' + domain + '">Publisher</source></item>').encode())


class FeedFallbackTests(unittest.TestCase):
    def test_publisher_filter(self):
        feed = Feed('reuters', 'Reuters via Google', 'https://news.google.com/rss', 'Macro', publisher_domain='reuters.com', via_google=True)
        for domain in ('evil.com', 'reuters.com.evil.com', 'notreuters.com'):
            with self.assertRaises(ValueError):
                parse_feed(google_rss(domain), feed)
        item = parse_feed(google_rss('www.reuters.com'), feed)[0]
        self.assertEqual(item['delivery'], 'google_news')
        self.assertEqual(item['summary_kind'], 'unavailable')
        self.assertEqual(item['summary'], '')

    def test_fallback_and_cache(self):
        feed = Feed('mc', 'Moneycontrol', 'https://www.moneycontrol.com/rss', 'India', publisher_domain='moneycontrol.com', fallback_url='https://news.google.com/rss')
        service = NewsService(MemoryTTLCache(), feeds=[feed])
        with patch('services.news.fetch', side_effect=[OSError(), google_rss('www.moneycontrol.com')]) as request:
            result = service.snapshot()
            self.assertEqual(result['status'], 'ok')
            self.assertIn('via Google News', result['items'][0]['source'])
            service.snapshot()
            self.assertEqual(request.call_count, 2)

    def test_direct_reuters_override(self):
        with patch.dict('os.environ', {'REUTERS_RSS_URL': 'https://example.com/licensed-rss'}):
            feed = get_feeds()[0]
        self.assertFalse(feed.via_google)
        self.assertEqual(feed.url, 'https://example.com/licensed-rss')
