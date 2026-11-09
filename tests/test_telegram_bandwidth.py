"""Paged Telegram reads share one verification and detect removals and edits."""
import unittest
from unittest.mock import patch
from app import create_app

class TelegramBandwidthTests(unittest.TestCase):
    def setUp(self):
        self.app = create_app({'TESTING': True})
        self.client = self.app.test_client()
        self.payload = {'status': 'ok', 'channel': 'news69k', 'items': [
            {'id': str(i), 'text': 'post ' + str(i), 'published_at': None}
            for i in range(1, 26)]}

    def test_version_is_small_and_pages_share_one_upstream_read(self):
        import json
        with patch('services.telegram.fetch', return_value=json.dumps(self.payload).encode()) as upstream:
            meta = self.client.get('/api/telegram/version').json
            self.assertNotIn('items', meta)
            first = self.client.get('/api/telegram?page=1').json
            third = self.client.get('/api/telegram?page=3').json
            self.assertEqual(len(first['items']), 10)
            self.assertEqual(len(third['items']), 5)
            self.assertEqual(first['total'], 25)
            self.assertEqual(first['version'], meta['version'])
            self.assertEqual(upstream.call_count, 1)
            self.client.get('/api/telegram?page=1&refresh=1')
            self.assertEqual(upstream.call_count, 1)

    def test_edits_deletions_expiry_and_invalid_page(self):
        service = self.app.extensions['market_services']['telegram']
        cache = self.app.extensions['market_cache']
        value = {'status': 'ok', 'channel': 'news69k', 'items': self.payload['items']}
        cache.set('telegram', value, 10)
        initial = self.client.get('/api/telegram/version').json['version']
        value['items'][0]['text'] = 'edited'
        cache.set('telegram', value, 10)
        self.assertNotEqual(initial, self.client.get('/api/telegram/version').json['version'])
        value['items'] = value['items'][:1]
        cache.set('telegram', value, 10)
        page = self.client.get('/api/telegram?page=999').json
        self.assertEqual(page['page'], 1)
        self.assertEqual(page['total'], 1)
        value['items'][0]['expires_at'] = '2000-01-01T00:00:00+00:00'
        cache.set('telegram', value, 10)
        self.assertEqual(self.client.get('/api/telegram?page=1').json['total'], 0)
        self.assertEqual(self.client.get('/api/telegram?page=nope').status_code, 400)

    def test_unavailable_version_does_not_expose_old_posts(self):
        with patch('services.telegram.fetch', side_effect=TimeoutError):
            response = self.client.get('/api/telegram/version')
            self.assertEqual(response.status_code, 503)
            self.assertNotIn('items', response.json)
            self.assertNotIn('ETag', response.headers)
