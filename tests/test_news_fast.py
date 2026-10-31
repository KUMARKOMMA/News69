"""Precomputed duplicate groups keep source filtering off the expensive path."""
import unittest
from unittest.mock import patch
from services.news import NewsService, prepare_groups, deduplicate
from services.cache import MemoryTTLCache
from feeds import get_feeds

class FastNewsTests(unittest.TestCase):
    def test_endpoint_filter_uses_precomputed_groups(self):
        items=[{'id':'a','headline':'Nifty market gains','summary':'bank shares','url':'https://one.test/a','source_id':'one','region':'India'},
               {'id':'b','headline':'Nifty market gains','summary':'bank shares','url':'https://two.test/b','source_id':'two','region':'India'},
               {'id':'c','headline':'Technology earnings outlook','summary':'chip shares','url':'https://two.test/c','source_id':'two','region':'US'}]
        items=prepare_groups(items)
        service=NewsService(MemoryTTLCache())
        service.cache.set('news',{'items':items,'sources':[],'status':'ok'},300)
        with patch('services.news.similar_title',side_effect=AssertionError('Must not compare titles during a request')):
            self.assertEqual(service.filtered()['total'],2)
            result=service.filtered('India',source='two')
            self.assertEqual([p['id'] for p in result['items']],['b'])
            self.assertNotIn('_duplicate_group',result['items'][0])
    def test_groups_preserve_original_duplicate_matching(self):
        items=[{'headline':title,'url':url} for title,url in [('Markets rise after new company earnings outlook','https://one.test/a'),('Markets rise after new company earnings outlook!','https://two.test/a'),('Gold prices fall on currency moves','https://three.test/b'),('Another article','https://three.test/b')]]
        from services.news import prepared_unique
        expected=deduplicate(items)
        self.assertEqual(prepared_unique(prepare_groups(items)),expected)
    def test_new_sources_have_direct_https_feeds(self):
        sources={f.id:f for f in get_feeds()}
        for name in ['axios','guardian','bbc','fed']:
            self.assertIn(name,sources)
            self.assertTrue(sources[name].url.startswith('https://'))
            self.assertTrue(sources[name].enabled)
