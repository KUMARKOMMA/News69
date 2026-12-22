"""Sitemap URLs are public, absolute and independent of providers or request hosts."""
import unittest
from unittest.mock import patch
from xml.etree.ElementTree import fromstring

from app import create_app


class SitemapTests(unittest.TestCase):
    def test_public_xml_and_robots_use_configured_origin(self):
        app = create_app({'TESTING': True, 'ADMIN_ORIGIN': 'https://news69-29e8.onrender.com/'})
        client = app.test_client()
        with patch('services.news.fetch', side_effect=AssertionError('No RSS fetch for sitemap')):
            response = client.get('/sitemap.xml', headers={'Host': 'untrusted.example'})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.mimetype, 'application/xml')
            root = fromstring(response.data)
            ns = {'s': 'http://www.sitemaps.org/schemas/sitemap/0.9'}
            urls = [node.text for node in root.findall('s:url/s:loc', ns)]
            self.assertEqual(urls, ['https://news69-29e8.onrender.com' + path
                                   for path in ('/', '/commodities/', '/events/', '/privacy', '/terms', '/disclaimer')])
            self.assertEqual(root.findall('s:url/s:lastmod', ns), [])
            self.assertIn('max-age=3600', response.headers['Cache-Control'])
            robots = client.get('/robots.txt')
            self.assertEqual(robots.status_code, 200)
            self.assertEqual(robots.mimetype, 'text/plain')
            self.assertIn('Sitemap: https://news69-29e8.onrender.com/sitemap.xml', robots.text)
            self.assertNotIn('Disallow: /\n', robots.text)
