"""Slow sources never hold the initial response or cached headlines hostage."""
import unittest
from threading import Event
from unittest.mock import patch
from services.news import NewsService
from services.cache import MemoryTTLCache
from services.common import now_iso
from feeds import Feed


class ProgressiveNewsTests(unittest.TestCase):
    def test_fast_source_visible_while_slow_source_still_running(self):
        release, published, slow_started = Event(), Event(), Event()
        class ObservedCache(MemoryTTLCache):
            def set(self, key, value, ttl_seconds):
                super().set(key, value, ttl_seconds)
                if value.get('items'):
                    published.set()
        service = NewsService(ObservedCache(), feeds=[
            Feed('fast', 'Fast', 'https://fast.test/rss', 'US'),
            Feed('slow', 'Slow', 'https://slow.test/rss', 'US')])
        def fetch(url, **kwargs):
            if 'slow.test' in url:
                slow_started.set()
                release.wait(3)
                raise TimeoutError()
            return b'<rss version="2.0"><channel><title>News</title><item><title>Market update</title><link>https://fast.test/story</link></item></channel></rss>'
        with patch('services.news.fetch', side_effect=fetch) as external:
            try:
                service.fast_snapshot()
                self.assertTrue(published.wait(2))
                result = service.filtered(progressive=True)
                self.assertTrue(result['refreshing'])
                self.assertEqual(result['items'][0]['headline'], 'Market update')
                service.fast_snapshot()
                self.assertTrue(slow_started.wait(2))
                self.assertEqual(external.call_count, 2)
            finally:
                release.set()
                self.assertTrue(service.lock.acquire(timeout=3))
                service.lock.release()
            self.assertFalse(service.fast_snapshot()['refreshing'])

    def test_expired_cache_is_returned_during_background_refresh(self):
        clock = [0]
        cache = MemoryTTLCache(clock=lambda: clock[0])
        cache.set('news', {'items':[{'headline':'Cached'}], 'sources':[],
                          'updated_at':now_iso(), 'status':'ok'}, 1)
        clock[0] = 2
        release = Event()
        service = NewsService(cache)
        def load(old, publish=None):
            release.wait(3)
            return old
        with patch.object(service, 'load', side_effect=load):
            try:
                result = service.fast_snapshot()
                self.assertTrue(result['refreshing'])
                self.assertEqual(result['items'][0]['headline'], 'Cached')
            finally:
                release.set()
                self.assertTrue(service.lock.acquire(timeout=3))
                service.lock.release()
