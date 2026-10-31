"""History proxy and background delivery do not block the live RSS service."""
import unittest
from unittest.mock import patch, MagicMock
from app import create_app
from services.history import NewsHistoryService
from services.news import NewsService
from services.cache import MemoryTTLCache
from feeds import Feed

class HistoryTests(unittest.TestCase):
    def test_proxy_keeps_archive_filters(self):
        app=create_app({'TESTING':True});history=app.extensions['news_history']
        with patch.object(history,'query',return_value={'status':'ok','items':[]}) as query:
            self.assertEqual(app.test_client().get('/api/news/history?source=axios&region=US&from=2026-10-25&q=bank').status_code,200)
            self.assertEqual(query.call_args.args[0],{'source':'axios','region':'US','from':'2026-10-25','q':'bank'})
        page=app.test_client().get('/').get_data(as_text=True)
        self.assertIn('id="source-history"',page)
        self.assertIn('aria-controls="history-news-panel"',page)
    def test_live_feed_survives_archive_queue_failure(self):
        service=NewsService(MemoryTTLCache(),feeds=[Feed('test','Test','https://example.com/rss','US')])
        service.archive=MagicMock();service.archive.submit.side_effect=RuntimeError()
        raw=b'<rss version="2.0"><channel><title>Test</title><item><title>Market news</title><link>https://example.com/story</link></item></channel></rss>'
        with patch('services.news.fetch',return_value=raw):result=service.load(None)
        self.assertEqual(result['status'],'ok');self.assertEqual(len(result['items']),1)
    def test_delivery_is_bounded_and_uses_fixed_bridge(self):
        service=NewsHistoryService({'NEWS69_ADMIN_BRIDGE_SECRET':'test'})
        # Keep the delivery thread under test control.
        service.running=True
        service.submit([{'source_id':'test','source':'Test','headline':'A','summary':'Brief','url':'https://example.com/a','region':'US','published_at':None}])
        with patch('services.history.bridge',return_value={'ok':True}) as bridge:
            service._deliver()
        self.assertFalse(service.running);self.assertFalse(service.pending)
        self.assertEqual(bridge.call_args.args[1],'history')
