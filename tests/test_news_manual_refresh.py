"""Explicit refresh bypasses fresh caches without spawning overlapping work."""
import unittest
from threading import Event
from unittest.mock import patch
from services.news import NewsService
from services.cache import MemoryTTLCache
from services.common import now_iso
from app import create_app

class ManualRefreshTests(unittest.TestCase):
    def test_force_bypasses_ttl_and_preserves_cards_until_completion(self):
        cache=MemoryTTLCache();service=NewsService(cache)
        old={'status':'ok','items':[{'id':'old'}],'sources':[],'updated_at':now_iso()}
        cache.set('news',old,300)
        release,started=Event(),Event()
        def load(prior,publish=None):
            started.set();release.wait(3)
            return {'status':'ok','items':[{'id':'new'}],'sources':[],'updated_at':now_iso()}
        with patch.object(service,'load',side_effect=load) as loading:
            try:
                self.assertEqual(service.fast_snapshot()['items'][0]['id'],'old')
                self.assertEqual(loading.call_count,0)
                pending=service.fast_snapshot(force=True)
                self.assertTrue(started.wait(2))
                self.assertTrue(pending['refreshing'])
                self.assertEqual(pending['items'][0]['id'],'old')
                service.fast_snapshot(force=True)
                self.assertEqual(loading.call_count,1)
            finally:
                release.set();self.assertTrue(service.lock.acquire(timeout=3));service.lock.release()
        self.assertEqual(service.fast_snapshot()['items'][0]['id'],'new')
        self.assertFalse(service.fast_snapshot()['refreshing'])
    def test_api_routes_refresh_to_force_path(self):
        app=create_app({'TESTING':True});service=app.extensions['market_services']['news']
        value={'status':'ok','items':[],'sources':[],'updated_at':now_iso()}
        with patch.object(service,'fast_snapshot',return_value=value) as snapshot:
            response=app.test_client().get('/api/news?source=axios&refresh=1')
            self.assertEqual(response.status_code,200)
            snapshot.assert_called_once_with(force=True)
        with patch.object(service,'fast_snapshot',return_value=value) as snapshot:
            app.test_client().get('/api/news?source=axios')
            snapshot.assert_called_once_with()
