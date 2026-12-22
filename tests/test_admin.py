"""Owner-only controls, CSRF, configuration application and SSRF protection."""
import copy
import socket
import unittest
from unittest.mock import patch
from app import create_app
from services.admin_settings import DEFAULT_SETTINGS,default_sources
from services.feed_security import public_target,fetch_managed_feed

class AdminTests(unittest.TestCase):
    def setUp(self):
        self.app=create_app({'TESTING':True,'NEWS69_ADMIN_BRIDGE_SECRET':'x'*48,'SERVER_NAME':'news69.onrender.com','PREFERRED_URL_SCHEME':'https'})
        self.client=self.app.test_client()
        self.origin={'Origin':'https://news69.onrender.com'}
        self.value={'revision':0,'sources':None,'settings':dict(DEFAULT_SETTINGS),'policies':{},'audit':[]}
    def login(self):
        with patch('admin.bridge',return_value={'ok':True}):
            self.assertEqual(self.client.post('/admin/api/session',base_url='https://news69.onrender.com',json={'ticket':'ticket-test-'+'a'*32},headers=self.origin).status_code,200)
        with self.client.session_transaction() as session:return session['csrf']
    def test_unauthenticated_and_cross_origin_requests_rejected(self):
        for path in ['state','backup','telegram','status']:
            self.assertEqual(self.client.get('/admin/api/'+path).status_code,401)
        self.assertEqual(self.client.post('/admin/api/session',json={'ticket':'a'*40},headers={'Origin':'https://evil.example'}).status_code,403)
        token=self.login()
        self.assertEqual(self.client.post('/admin/api/state',json={},headers=self.origin).status_code,403)
        self.assertEqual(self.client.post('/admin/api/state',json={},headers={'Origin':'https://evil.example','X-CSRF-Token':token}).status_code,403)
    def test_bot_ticket_signs_in_with_cloudflare_gateway_enabled(self):
        self.app.config['NEWS69_CLOUDFLARE_ADMIN'] = True
        self.assertEqual(self.client.get('/admin/api/state').status_code, 401)
        ticket = 'ticket-test-' + 'a' * 32
        with patch('admin.bridge', return_value={'ok': True}) as bridge:
            response = self.client.post('/admin/api/session', json={'ticket': ticket}, headers=self.origin)
        self.assertEqual(response.status_code, 200)
        bridge.assert_called_once_with(self.app.config, 'session', method='POST', payload={'ticket': ticket})
        with self.client.session_transaction() as owner_session:
            self.assertIn('sid', owner_session)

    def test_configuration_reaches_public_site_and_safe_backup(self):
        token=self.login()
        value=copy.deepcopy(self.value)
        value['revision']=1;value['sources']=default_sources();value['sources'][0]['tab']=False
        value['settings'].update(name='Custom News',telegram_seconds=5,notice='Not investment advice. Testing owner changes.')
        value['policies']={'terms':'Custom policy text. '+('Terms for testing. '*5)}
        self.app.extensions['site_settings'].accept(value)
        home=self.client.get('/').get_data(as_text=True)
        self.assertIn('Custom News<span class="brand-caption">',home)
        self.assertIn('<title>Latest Financial Market News | News69</title>',home)
        self.assertNotIn('id="source-reuters"',home)
        self.assertEqual(self.app.extensions['market_services']['telegram'].ttl,5)
        self.assertIn('Custom policy text.',self.client.get('/terms').get_data(as_text=True))
        with patch('admin.bridge',return_value=value):
            result=self.client.get('/admin/api/backup').get_json()
        self.assertEqual(set(result['config']),{'sources','settings','policies'})
        self.assertNotIn('csrf',str(result))
        self.assertNotIn('BRIDGE_SECRET',str(result))
        with patch('admin.bridge',return_value=value),patch('admin.public_target',return_value=(None,'1.1.1.1')):
            response=self.client.post('/admin/api/state',json=value,headers={**self.origin,'X-CSRF-Token':token})
        self.assertEqual(response.status_code,200)
        self.assertEqual(self.client.post('/admin/api/logout',json={},headers={**self.origin,'X-CSRF-Token':token}).status_code,200)
        self.assertEqual(self.client.get('/admin/api/state').status_code,401)
    def test_local_dns_and_redirect_targets_are_blocked(self):
        for address in ['127.0.0.1','10.0.0.1','169.254.169.254','::1','100.64.0.1']:
            with patch('socket.getaddrinfo',return_value=[(socket.AF_INET,socket.SOCK_STREAM,6,'',(address,443))]):
                with self.assertRaises(ValueError):public_target('https://feed.example/rss')
        with patch('socket.getaddrinfo',return_value=[(socket.AF_INET,socket.SOCK_STREAM,6,'',('1.1.1.1',443)),(socket.AF_INET,socket.SOCK_STREAM,6,'',('10.0.0.1',443))]):
            with self.assertRaises(ValueError):public_target('https://feed.example/rss')
        for url in ['http://example.com/rss','https://user:pass@example.com/rss','https://example.com:8080/rss']:
            with self.assertRaises(ValueError):public_target(url)
        token=self.login()
        with patch('admin.public_target',side_effect=ValueError('private')),patch('admin.bridge') as save:
            response=self.client.post('/admin/api/state',json={**self.value,'sources':[{'url':'https://127.0.0.1/'}]},headers={**self.origin,'X-CSRF-Token':token})
            self.assertEqual(response.status_code,400);save.assert_not_called()
    def test_admin_entry_is_public_but_contains_no_private_data(self):
        response=self.client.get('/admin')
        self.assertEqual(response.status_code,200)
        self.assertIn('Continue with Telegram owner login',response.get_data(as_text=True))
        self.assertNotIn('x'*48,response.get_data(as_text=True))
        self.assertEqual(response.headers['Cache-Control'],'no-store')

    def test_links_tab_and_sync_require_an_active_owner_session(self):
        self.app.config['NEWS69_CLOUDFLARE_ADMIN'] = True
        public = self.client.get('/').get_data(as_text=True)
        self.assertNotIn('data-screen="links"', public)
        self.assertNotIn('admin_links.js', public)
        self.assertEqual(self.client.get('/admin/links').status_code, 302)
        self.assertEqual(self.client.get('/admin/api/links').status_code, 401)

        token = self.login()
        dashboard = self.client.get('/admin').get_data(as_text=True)
        self.assertIn('data-screen="links"', dashboard)
        self.assertNotIn('admin_links.js', dashboard)
        self.assertTrue(self.client.get('/admin/links').location.endswith('#links'))

        with patch('services.cloudflare_admin.worker_response', return_value=self.app.response_class('{"links":[]}')) as bridge:
            response = self.client.get('/admin/api/links')
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.headers['Cache-Control'], 'no-store')
            self.assertEqual(response.headers['X-Robots-Tag'], 'noindex, nofollow')
            self.assertEqual(self.client.post('/admin/api/links', json={}, headers=self.origin).status_code, 403)
            self.assertEqual(bridge.call_count, 1)
            response = self.client.post('/admin/api/links', json={}, headers={**self.origin, 'X-CSRF-Token': token})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(bridge.call_count, 2)

        response = self.client.post('/admin/api/logout', json={}, headers={**self.origin, 'X-CSRF-Token': token})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.client.get('/admin/api/links').status_code, 401)

    def test_tab_appearance_roundtrip_and_public_metadata(self):
        token=self.login()
        for enabled in (False, True):
            value=copy.deepcopy(self.value)
            value['sources']=default_sources()
            value['settings']['tab_themes_enabled']=enabled
            with patch('admin.bridge',return_value=value),patch('admin.public_target',return_value=(None,'1.1.1.1')):
                response=self.client.post('/admin/api/state',json=value,headers={**self.origin,'X-CSRF-Token':token})
            self.assertEqual(response.status_code,200)
            self.assertIs(response.get_json()['settings']['tab_themes_enabled'],enabled)
            home=self.client.get('/').get_data(as_text=True)
            self.assertEqual('<body class="tab-themes"' in home,enabled)
            for path in ('/api/news/version','/api/market-data/version'):
                self.assertIs(self.client.get(path).get_json()['tab_themes_enabled'],enabled)
