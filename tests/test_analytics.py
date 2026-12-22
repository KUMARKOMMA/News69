"""Public-only analytics with browser opt-out config and security policy coverage."""
import os
import unittest
from bs4 import BeautifulSoup
from unittest.mock import patch
from app import create_app
from config import load_config

class AnalyticsTests(unittest.TestCase):
    def test_disabled_by_default(self):
        app=create_app({'TESTING':True,'GOOGLE_ANALYTICS_ID':''})
        response=app.test_client().get('/')
        self.assertNotIn('analytics-consent',response.get_data(as_text=True))
        self.assertNotIn('googletagmanager.com',response.headers['Content-Security-Policy'])

    def test_public_pages_only_and_no_inline_script(self):
        client=create_app({'TESTING':True,'GOOGLE_ANALYTICS_ID':'G-X67QQ3T58D'}).test_client()
        for path in ['/','/privacy','/terms','/disclaimer']:
            response=client.get(path);html=response.get_data(as_text=True)
            self.assertIn('data-measurement-id="G-X67QQ3T58D"',html)
            self.assertIn('analytics-reject',html)
            self.assertIn('js/analytics.js',html)
            self.assertIn("https://www.googletagmanager.com",response.headers['Content-Security-Policy'])
            directives = {field.split()[0]:field.split()[1:] for field in response.headers['Content-Security-Policy'].split(';') if field.strip()}
            self.assertNotIn("'unsafe-inline'", directives['script-src'])
            self.assertNotIn("'unsafe-eval'", directives['script-src'])
            self.assertNotIn("'unsafe-inline'", directives.get('script-src-attr', []))
        response=client.get('/admin')
        self.assertNotIn('js/analytics.js',response.get_data(as_text=True))
        self.assertNotIn('googletagmanager.com',response.headers['Content-Security-Policy'])

    def test_privacy_disclosure_survives_custom_policy(self):
        app=create_app({'TESTING':True,'GOOGLE_ANALYTICS_ID':'G-X67QQ3T58D'})
        app.extensions['site_settings'].value['policies']={'privacy':'Owner custom text'}
        html=app.test_client().get('/privacy').get_data(as_text=True)
        self.assertIn('Owner custom text',html)
        self.assertIn('Optional Google Analytics',html)
        self.assertIn('Rejecting stops future measurements',html)

    def test_ad_loader_uses_the_dashboard_response_nonce(self):
        app = create_app({'TESTING': True, 'NEWS69_SHARED_NEWS': False})
        client = app.test_client()
        nonces = []
        for path in ('/', '/', '/commodities/', '/events/'):
            response = client.get(path)
            soup = BeautifulSoup(response.data, 'html.parser')
            loader = soup.select_one('script[src^="https://pagead2.googlesyndication.com/"]')
            nonce = loader['nonce']
            script_policy = next(part.strip() for part in response.headers['Content-Security-Policy'].split(';')
                                 if part.strip().startswith('script-src '))
            self.assertIn(f"'nonce-{nonce}'", script_policy.split())
            self.assertNotIn("'unsafe-inline'", script_policy.split())
            nonces.append(nonce)
        self.assertEqual(len(set(nonces)), len(nonces))
        self.assertNotIn('pagead2.googlesyndication.com', client.get('/privacy').get_data(as_text=True))

    def test_measurement_id_validation(self):
        with patch.dict(os.environ,{'GOOGLE_ANALYTICS_ID':' g-x67qq3t58d '}):
            self.assertEqual(load_config(read_dotenv=False)['GOOGLE_ANALYTICS_ID'],'G-X67QQ3T58D')
        with patch.dict(os.environ,{'GOOGLE_ANALYTICS_ID':'<script>'}):
            with self.assertRaises(ValueError):load_config(read_dotenv=False)
