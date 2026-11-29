"""The Render gateway preserves the Worker's owner and CSRF checks."""
from email.message import Message
from io import BytesIO
from unittest import TestCase, main
from unittest.mock import patch
from flask import Flask
from services.cloudflare_admin import install_cloudflare_admin


class Upstream(BytesIO):
    def __init__(self, status, body=b'{}'):
        super().__init__(body)
        self.status = status
        self.headers = Message()
        self.headers['Content-Type'] = 'application/json'


class GatewayTests(TestCase):
    def setUp(self):
        app = Flask(__name__)
        self.origin = 'https://news69-kumar2.onrender.com'
        app.config.update(NEWS69_CLOUDFLARE_ADMIN=True, ADMIN_ORIGIN=self.origin)
        install_cloudflare_admin(app)
        self.client = app.test_client()

    def test_reader_uses_only_cloudflare_session(self):
        self.client.set_cookie('__Host-news69_admin', 'local-only')
        self.client.set_cookie('__Host-news69_cf_admin', 'worker-session')
        with patch('services.cloudflare_admin.build_opener') as opener:
            opener.return_value.open.return_value = Upstream(401)
            self.assertEqual(self.client.get('/admin/api/state').status_code, 401)
            req = opener.return_value.open.call_args.args[0]
            self.assertEqual(req.get_header('Cookie'), '__Host-news69_admin=worker-session')
            self.assertEqual(req.full_url,'https://news69-worker.kommasvjc.workers.dev/admin/api/state')

    def test_write_requires_origin_and_relays_csrf(self):
        with patch('services.cloudflare_admin.build_opener') as opener:
            self.assertEqual(self.client.post('/admin/api/state',json={}).status_code,403)
            opener.assert_not_called()
            opener.return_value.open.return_value = Upstream(409)
            res = self.client.post('/admin/api/state',json={'revision':1},
                                   headers={'Origin':self.origin,'X-CSRF-Token':'test'})
            self.assertEqual(res.status_code,409)
            req=opener.return_value.open.call_args.args[0]
            self.assertEqual(req.get_header('X-csrf-token'),'test')
            self.assertEqual(req.get_header('Origin'),'https://news69-worker.kommasvjc.workers.dev')

    def test_cookie_is_owner_only_and_uses_separate_name(self):
        reply = Upstream(200)
        reply.headers['Set-Cookie']='__Host-news69_login=opaque; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=600'
        with patch('services.cloudflare_admin.build_opener') as opener:
            opener.return_value.open.return_value = reply
            cookie = self.client.get('/admin/api/login-config').headers['Set-Cookie']
            for part in ['__Host-news69_cf_login=opaque','Secure','HttpOnly','SameSite=Strict','Path=/']:
                self.assertIn(part,cookie)

    def test_unlisted_routes_never_leave_render(self):
        with patch('services.cloudflare_admin.build_opener') as opener:
            self.assertEqual(self.client.post('/admin/api/migration/import',json={}).status_code,404)
            opener.assert_not_called()


if __name__ == '__main__':
    main()
