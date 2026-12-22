"""Source filters compose with region/search without losing publisher copies."""
import unittest
from datetime import datetime, timezone
from unittest.mock import patch
from app import create_app
from feeds import Feed
from services.news import NewsService
from services.cache import MemoryTTLCache

class SourceTests(unittest.TestCase):
    def setUp(self):
        self.service=NewsService(MemoryTTLCache(),feeds=[Feed('one','One','https://one.test/rss','India'),Feed('two','Two','https://two.test/rss','US')])
        items=[{'id':'1','source_id':'one','region':'India','headline':'Nifty market report','summary':'Bank shares','url':'https://one.test/a','published_at':'2026-10-30T01:00:00+00:00'},
               {'id':'2','source_id':'two','region':'India','headline':'Nifty market report','summary':'Bank shares','url':'https://two.test/a','published_at':'2026-10-30T01:00:00+00:00'},
               {'id':'3','source_id':'two','region':'US','headline':'Technology outlook','summary':'Chip companies','url':'https://two.test/b','published_at':'2026-10-30T00:00:00+00:00'}]
        self.service.cache.set('news',{'status':'ok','items':items,'sources':[]},300)
    @patch('services.news.datetime', wraps=datetime)
    def test_source_region_query_counts_before_limit(self, clock):
        clock.now.return_value = datetime(2026, 10, 30, 12, tzinfo=timezone.utc)
        result=self.service.filtered('India','bank',1,source='two')
        self.assertEqual([p['id'] for p in result['items']],['2'])
        self.assertEqual(result['source_counts'],{'one':1,'two':1,'all':1})
        self.assertEqual(result['total'],1)
        self.assertEqual(self.service.filtered(source='all')['total'],2)
        self.assertEqual(self.service.filtered('Europe',source='two')['items'],[])
    def test_loading_retains_each_publishers_copy(self):
        rss=b'<rss version="2.0"><channel><title>News</title><item><title>Identical story</title><link>https://publisher.test/a</link></item></channel></rss>'
        with patch('services.news.fetch',return_value=rss):
            result=self.service.load(None)
        self.assertEqual({p['source_id'] for p in result['items']},{'one','two'})
    def test_api_source_validation_and_tabs(self):
        app=create_app({'TESTING':True,'NEWS69_SHARED_NEWS':False});client=app.test_client()
        self.assertEqual(client.get('/api/news?source=unknown').status_code,400)
        service=app.extensions['market_services']['news']
        service.cache.set(service.key, {'status':'ok','items':[],'sources':[]}, 300)
        with patch.object(service,'fast_snapshot',side_effect=AssertionError('Unexpected publisher request')):
            result=client.get('/api/news?source=cnbc&region=India&q=bank').get_json()
            self.assertEqual(result['source'],'cnbc')
            self.assertIn('cnbc',result['source_counts'])
        page=client.get('/').get_data(as_text=True)
        self.assertIn('id="source-cnbc"',page)
        self.assertIn('id="source-news-panel"',page)
        self.assertNotIn('Manage posts',page)
