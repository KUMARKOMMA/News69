"""Public policies and investment notices remain accessible without providers."""
import unittest
from unittest.mock import patch
from app import create_app

class LegalPageTests(unittest.TestCase):
    def test_policies_are_public_linked_and_do_not_fetch_external_data(self):
        app=create_app({'TESTING':True});client=app.test_client()
        with patch('services.news.fetch',side_effect=AssertionError('No feed calls for policies')):
            for path,title in [('/privacy','Privacy Policy'),('/terms','Terms of Use'),('/disclaimer','Market &amp; Investment Disclaimer')]:
                response=client.get(path)
                self.assertEqual(response.status_code,200)
                self.assertEqual(response.headers['Cache-Control'],'no-store')
                html=response.get_data(as_text=True)
                self.assertIn(title,html)
                self.assertIn('Not investment advice',html)
                self.assertIn('kommasvjc@gmail.com',html)
                for target in ['/privacy','/terms','/disclaimer']:
                    self.assertIn('href="'+target+'"',html)
                self.assertNotIn('src="/static/js/app.js',html)
        home=client.get('/').get_data(as_text=True)
        for target in ['/privacy','/terms','/disclaimer']:
            self.assertIn('href="'+target+'"',home)
        self.assertIn('Not investment advice',home)
    def test_privacy_discloses_current_processing(self):
        html=create_app({'TESTING':True}).test_client().get('/privacy').get_data(as_text=True)
        for label in ['localStorage','24 hours','Gemini','Render','Cloudflare D1','Telegram','30 minutes']:
            self.assertIn(label,html)
        self.assertNotIn('Netlify', html)

    def test_custom_privacy_text_is_preserved(self):
        app = create_app({'TESTING': True})
        app.extensions['site_settings'].value['policies'] = {'privacy': 'My custom policy'}
        html = app.test_client().get('/privacy').get_data(as_text=True)
        self.assertIn('My custom policy', html)
        self.assertNotIn('Render hosts the public website', html)
