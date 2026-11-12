"""RSS images are references only and must not trigger server downloads."""
import unittest
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import patch
from services.news import rss_image, rss_image_url, parse_feed

class RSSImageTests(unittest.TestCase):
    def test_thumbnail_preferred_and_relative_feed_images(self):
        entry={'media_thumbnail':[{'url':'https://cdn.example.com/thumb.jpg'}],
               'media_content':[{'url':'https://cdn.example.com/full.jpg','type':'image/jpeg'}]}
        self.assertEqual(rss_image(entry,'https://example.com/news'),'https://cdn.example.com/thumb.jpg')
        self.assertEqual(rss_image({'summary':'<img src="/photo.jpg">'} ,'https://example.com/news'),'https://example.com/photo.jpg')
        self.assertEqual(rss_image({'enclosures':[{'href':'https://cdn.example.com/image.webp','type':'image/webp'}]},'https://example.com/news'),'https://cdn.example.com/image.webp')

    def test_missing_tracking_and_unsafe_images_are_skipped(self):
        self.assertIsNone(rss_image({},'https://example.com/news'))
        self.assertIsNone(rss_image({'summary':'<img width="1" height="1" src="https://cdn.example.com/pixel.gif">'} ,'https://example.com/news'))
        for url in ['http://cdn.example.com/a.jpg','javascript:alert(1)','data:image/png;base64,abc',
                    'https://localhost/x','https://127.0.0.1/a','https://127.1/a',
                    'https://host.internal/a','https://user:pass@cdn.example.com/a.jpg']:
            with self.subTest(url=url):
                self.assertIsNone(rss_image_url(url,'https://example.com/news'))

    def test_parser_keeps_rss_reference_without_network_and_skips_aggregator_icons(self):
        feed=SimpleNamespace(id='test',name='Test',region='US',via_google=False,publisher_domain='example.com')
        raw=b'''<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>News</title><item><title>Markets rise after company earnings</title><link>https://example.com/story</link><pubDate>Thu, 05 Nov 2026 12:00:00 GMT</pubDate><source url="https://example.com">Example</source><media:thumbnail url="https://cdn.example.com/photo.jpg"/></item></channel></rss>'''
        with patch('services.news.fetch',side_effect=AssertionError('No image downloads')), patch('services.news.fetch_managed_feed',side_effect=AssertionError('No image downloads')):
            item=parse_feed(raw,feed,datetime(2026,11,5,13,tzinfo=timezone.utc))[0]
            self.assertEqual(item['image_url'],'https://cdn.example.com/photo.jpg')
            feed.via_google=True
            self.assertIsNone(parse_feed(raw,feed,datetime(2026,11,5,13,tzinfo=timezone.utc))[0]['image_url'])

if __name__=='__main__':
    unittest.main()
