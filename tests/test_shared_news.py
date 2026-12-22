import io
import json
import unittest
from logging import getLogger
from threading import Lock
from types import SimpleNamespace
from unittest.mock import patch
from urllib.error import URLError

from services.cache import MemoryTTLCache
from services.shared_news import SharedNews


class SharedNewsTests(unittest.TestCase):
    def setUp(self):
        self.cache = MemoryTTLCache()
        news = SimpleNamespace(cache=self.cache, key='news', ttl=300, timeout=2, lock=Lock())
        self.shared = SharedNews(news, getLogger(__name__))
        self.previous = self.snapshot('2026-11-30T05:00:00+00:00')
        self.cache.set('news', self.previous, 300)

    @staticmethod
    def snapshot(timestamp):
        return {'updated_at': timestamp, 'status': 'degraded', 'items': [{'id': 'story'}], 'sources': []}

    def sync_with(self, *args, **kwargs):
        with patch('services.shared_news.urlopen', *args, **kwargs) as fetch:
            self.shared.lock.acquire()
            self.shared._refresh()
        self.assertFalse(self.shared.lock.locked())
        return fetch.call_args.args[0]

    def test_adopts_a_newer_worker_snapshot(self):
        latest = self.snapshot('2026-11-30T05:30:00Z')
        request = self.sync_with(return_value=io.BytesIO(json.dumps(latest).encode()))
        self.assertEqual(self.cache.get('news'), latest)
        self.assertEqual(request.get_header('User-agent'), 'News69-Kumar2/1.0')

    def test_keeps_the_existing_snapshot_if_worker_is_older(self):
        older = self.snapshot('2026-11-30T04:30:00Z')
        self.sync_with(return_value=io.BytesIO(json.dumps(older).encode()))
        self.assertEqual(self.cache.get('news'), self.previous)

    def test_keeps_the_existing_snapshot_on_network_failure(self):
        with self.assertLogs(__name__, level='WARNING'):
            self.sync_with(side_effect=URLError('offline'))
        self.assertEqual(self.cache.get('news'), self.previous)

    def test_coalesces_refreshes_inside_the_poll_interval(self):
        with patch('services.shared_news.Thread') as thread, patch('services.shared_news.monotonic', return_value=1):
            self.shared.sync()
            self.shared.lock.release()
            self.shared.sync()
        thread.return_value.start.assert_called_once()

    def test_new_failure_metadata_reaches_readers_without_faking_a_success(self):
        degraded = {**self.previous, 'last_attempt_at':'2026-11-30T05:05:00Z',
                    'sources':[{'id':'reuters', 'status':'unavailable'}],
                    'items':[{'id':'story', 'stale':True}]}
        self.sync_with(return_value=io.BytesIO(json.dumps(degraded).encode()))
        self.assertEqual(self.cache.get('news'), degraded)
        self.sync_with(return_value=io.BytesIO(json.dumps(self.previous).encode()))
        self.assertEqual(self.cache.get('news'), degraded)
