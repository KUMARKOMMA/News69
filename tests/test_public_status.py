from pathlib import Path
from datetime import datetime, timezone, timedelta
from unittest import TestCase
from unittest.mock import patch
from flask import jsonify
from app import create_app


class PublicStatus(TestCase):
    def setUp(self):
        self.app = create_app(dict(TESTING=True, NEWS69_SHARED_NEWS=False))
        self.client = self.app.test_client()

    def test_service_can_be_up_while_data_is_missing_or_stale(self):
        stale = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()
        self.app.extensions['market_cache'].set('news',dict(status='ok',updated_at=stale),300)
        data = self.client.get('/api/health').json
        self.assertEqual((data['status'],data['service']),('degraded','up'))
        self.assertFalse(data['providers']['news']['fresh'])
        self.assertEqual(data['providers']['news']['status'],'stale')
        self.assertEqual(data['providers']['quotes']['status'],'not_initialized')

    def test_shared_snapshot_outage_does_not_start_provider_collection(self):
        self.app.extensions['shared_news'] = object()
        def unavailable(*args):
            response = jsonify(status='unavailable')
            response.status_code = 503
            return response
        with patch('app.shared_public_feed',side_effect=unavailable), patch.object(
            self.app.extensions['background_reads'],'snapshot',side_effect=AssertionError('Unexpected provider lookup')):
            for path in ('events','weekly','quotes?tab=markets','quotes?tab=assets'):
                self.assertEqual(self.client.get('/api/'+path).status_code,503)
            self.assertEqual(self.client.get('/api/health').json['status'],'degraded')
        with patch('app.shared_public_feed',side_effect=lambda name:jsonify(status='ok',events=[])):
            self.assertEqual(self.client.get('/api/events').json,dict(status='ok',events=[]))

    def test_custom_privacy_correction_preserves_owner_text_and_preferences(self):
        self.app.config['GOOGLE_ANALYTICS_ID']='G-EXAMPLE123'
        old = ('Owner opening. The current public dashboard has no advertising or third-party analytics scripts '
               'and does not set a public visitor login cookie. Owner closing.')
        saved = self.app.extensions['site_settings'].value
        saved['policies'] = {'privacy':old}
        page = self.client.get('/privacy').text
        for text in ('Owner opening.', 'Owner closing.', 'Analytics is enabled by default', 'Google AdSense',
                     'storage is blocked', 'Analytics preferences'):
            self.assertIn(text,page)
        self.assertNotIn('no advertising or third-party analytics',page)
        self.assertEqual(saved['policies']['privacy'],old)

    def test_ads_txt_is_served_from_the_root(self):
        response = self.client.get('/ads.txt')
        self.assertEqual(response.status_code,200)
        self.assertEqual(response.mimetype,'text/plain')
        self.assertEqual(response.data, (Path(self.app.root_path)/'ads.txt').read_bytes())
        response.close()
