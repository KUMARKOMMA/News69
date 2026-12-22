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

class NewsQualityTests(unittest.TestCase):
    def setUp(self):
        from datetime import datetime, timezone
        self.now = datetime(2026, 12, 22, 10, tzinfo=timezone.utc)
        self.feed = Feed('one', 'One', 'https://one.test/rss', 'US')

    def test_dates_keep_their_meaning_and_last_week_has_separate_bounds(self):
        from datetime import timedelta
        entries = [
            ('old', '<pubDate>Sat, 12 Dec 2026 09:00:00 GMT</pubDate><updated>2026-12-22T09:00:00Z</updated>'),
            ('invalid', '<pubDate>unknown</pubDate>'),
            ('missing', ''),
            ('future', '<pubDate>Wed, 23 Dec 2026 09:00:00 GMT</pubDate>'),
            ('updated', '<updated>2026-12-22T09:00:00Z</updated>'),
        ]
        xml = '<rss version="2.0"><channel>' + ''.join(
            f'<item><title>{key}</title><link>https://one.test/{key}</link>{dates}</item>'
            for key, dates in entries) + '</channel></rss>'
        latest = parse_feed(xml, self.feed, now=self.now)
        self.assertEqual([row['headline'] for row in latest], ['invalid', 'missing', 'updated'])
        self.assertEqual([row['date_status'] for row in latest], ['invalid', 'missing', 'missing'])
        self.assertEqual(latest[-1]['updated_at'], '2026-12-22T09:00:00+00:00')
        self.assertTrue(all(row['published_at'] is None for row in latest))
        self.assertTrue(all(row['collected_at'] == self.now.isoformat() for row in latest))
        weekly = parse_feed(xml, self.feed, now=self.now, published_after=self.now - timedelta(days=11),
                            published_before=self.now - timedelta(days=9))
        self.assertEqual([row['headline'] for row in weekly], ['old'])

    def test_stored_rows_age_out_before_pagination(self):
        from datetime import datetime, timedelta, timezone
        now = datetime.now(timezone.utc)
        service = NewsService(MemoryTTLCache(), feeds=[self.feed])
        rows = [{'id': str(i), 'source_id': 'one', 'region': 'US', 'headline': f'Story {i}', 'summary': '',
                 'url': f'https://one.test/{i}', 'published_at': (now - timedelta(days=i)).isoformat()}
                for i in (9, 1, 2)]
        service.cache.set('news', {'items': rows, 'sources': [], 'status': 'ok', 'updated_at': now.isoformat()}, 300)
        page = service.filtered(limit=1, stored_only=True, locate='2')
        self.assertEqual((page['total'], page['story_index'], page['items'][0]['id']), (2, 1, '1'))
        self.assertEqual([item['id'] for item in service.homepage_headlines()], ['1', '2'])

    def test_equivalent_links_and_labels_do_not_merge_different_price_changes(self):
        from services.news import deduplicate, prepared_unique, prepare_groups
        rows = [{'headline': 'Stocks move +10%', 'url': 'https://one.test/a?utm_campaign=daily'},
                {'headline': 'Another title', 'url': 'https://one.test/a/#ref'},
                {'headline': 'Stocks move +10% - Reuters', 'url': 'https://two.test/a', 'delivery': 'google_news'},
                {'headline': 'Stocks move -10%', 'url': 'https://two.test/b'},
                {'headline': 'Stocks move +20%', 'url': 'https://two.test/c'}]
        self.assertEqual(deduplicate(rows), [rows[0], rows[3], rows[4]])
        self.assertEqual(prepared_unique(prepare_groups(rows)), [rows[0], rows[3], rows[4]])
