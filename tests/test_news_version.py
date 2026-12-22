import unittest
from unittest.mock import patch
from app import create_app


class NewsVersionTests(unittest.TestCase):
    def test_version_tracks_cache_without_fetching_news(self):
        app = create_app({'TESTING': True})
        cache = app.extensions['market_cache']
        client = app.test_client()
        with patch.object(app.extensions['market_services']['news'], 'load', side_effect=AssertionError('No publisher fetch')):
            metadata = client.get('/api/news/version').json
            self.assertIsNone(metadata['version'])
            self.assertEqual(metadata['schedule']['timezone'], 'Asia/Kolkata')
            for field in ('photos_enabled', 'news_alerts_enabled', 'tab_themes_enabled'):
                self.assertIsInstance(metadata[field], bool)
            cache.set('news', {'items': []}, 300)
            first = client.get('/api/news/version')
            self.assertEqual(first.json['version'], cache.inspect('news')['updated_at'])
            self.assertEqual(first.headers['Cache-Control'], 'no-store')
            cache.set('news', {'items': [{'id': 'new'}]}, 300)
            self.assertNotEqual(first.json['version'], client.get('/api/news/version').json['version'])
