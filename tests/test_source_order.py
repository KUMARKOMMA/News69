"""Publisher recency survives filters and follows real RSS/Atom story timestamps."""
import unittest
from datetime import datetime,timezone
from unittest.mock import patch
from app import create_app
from feeds import Feed
from services.news import NewsService,parse_feed,story_timestamp
from services.cache import MemoryTTLCache

class SourceOrderTests(unittest.TestCase):
    @patch('services.news.datetime', wraps=datetime)
    def test_recency_is_global_before_filters_and_limit(self, clock):
        clock.now.return_value = datetime(2026, 11, 1, 12, tzinfo=timezone.utc)
        service=NewsService(MemoryTTLCache(),feeds=[Feed('one','One','https://one.test/rss','US'),Feed('two','Two','https://two.test/rss','India'),Feed('none','None','https://none.test/rss','Asia')])
        items=[dict(id='1',source_id='one',region='US',headline='Technology earnings',summary='',url='https://one.test/a',published_at='2026-10-31T09:00:00+00:00',updated_at='2026-11-01T06:00:00+00:00'),dict(id='2',source_id='two',region='India',headline='Nifty outlook',summary='',url='https://two.test/a',published_at='2026-11-01T05:00:00+00:00')]
        service.cache.set('news',dict(status='ok',items=items,sources=[]),300)
        result=service.filtered('India','nifty',1,source='two')
        self.assertEqual(len(result['items']),1)
        self.assertEqual(result['source_latest'],{'one':'2026-11-01T06:00:00+00:00','two':'2026-11-01T05:00:00+00:00','none':None})
        self.assertEqual(service.filtered('Europe','missing',1)['source_latest'],result['source_latest'])

    def test_explicit_atom_update_is_distinct_from_publication(self):
        atom=b'''<feed xmlns="http://www.w3.org/2005/Atom"><title>News</title><entry><title>Company earnings</title><id>https://one.test/a</id><link href="https://one.test/a"/><published>2026-10-31T09:00:00Z</published><updated>2026-11-01T06:00:00Z</updated></entry></feed>'''
        now=datetime(2026,11,1,12,tzinfo=timezone.utc)
        item=parse_feed(atom,Feed('one','One','https://one.test/rss','US'),now=now)[0]
        self.assertEqual(item['published_at'],'2026-10-31T09:00:00+00:00')
        self.assertEqual(story_timestamp(item),'2026-11-01T06:00:00+00:00')
        future=atom.replace(b'2026-11-01T06:00:00Z',b'2026-11-02T06:00:00Z')
        item=parse_feed(future,Feed('one','One','https://one.test/rss','US'),now=now)[0]
        self.assertIsNone(item['updated_at'])

    def test_updated_story_moves_ahead_of_newer_publication(self):
        feed=Feed('one','One','https://one.test/rss','US');service=NewsService(MemoryTTLCache(),feeds=[feed])
        items=[dict(headline='Old article with update',url='https://one.test/a',source_id='one',published_at='2026-10-30T09:00:00+00:00',updated_at='2026-11-01T06:00:00+00:00'),dict(headline='New article',url='https://one.test/b',source_id='one',published_at='2026-11-01T05:00:00+00:00')]
        with patch('services.news.fetch',return_value=b'rss'),patch('services.news.parse_feed',return_value=items):result=service.load(None)
        self.assertEqual(result['items'][0]['url'],'https://one.test/a')

    def test_template_keeps_history_in_region_row(self):
        page=create_app({'TESTING':True}).test_client().get('/').get_data(as_text=True)
        self.assertIn('source-tab-time',page);self.assertIn('source-tab-newest',page)
        self.assertRegex(page, r'/static/js/app\.js\?v=[a-z0-9-]+')
        nav=page.split('id="news-source-tabs"',1)[1].split('id="current-news-controls"',1)[0]
        self.assertNotIn('id="source-history"',nav)
