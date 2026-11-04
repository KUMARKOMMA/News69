import unittest
from unittest.mock import patch
from flask import Flask,session,jsonify
from poch_admin import install

class LoginTests(unittest.TestCase):
 def setUp(self):
  self.app=Flask(__name__,template_folder='../templates');self.app.secret_key='test-cookie-key'
  self.app.config.update(ADMIN_ORIGIN='https://news69.onrender.com',SESSION_COOKIE_SECURE=True,SESSION_COOKIE_HTTPONLY=True,SESSION_COOKIE_SAMESITE='Strict')
  self.app.extensions['admin_sessions']={}
  install(self.app,'s'*32,'42');self.client=self.app.test_client()
  @self.app.get('/check')
  def check():return jsonify(dict(session))
  self.auth={'Authorization':'Bearer '+'s'*32};self.origin={'Origin':'https://news69.onrender.com'}
 def issue(self):return self.client.post('/admin/poch/tickets',json={'owner':'42'},headers=self.auth)
 def login(self,token,headers=None):return self.client.post('/admin/poch/session',json={'ticket':token},headers=self.origin if headers is None else headers)
 def test_ticket_issuer_requires_bearer_and_owner(self):
  self.assertEqual(self.client.post('/admin/poch/tickets',json={'owner':'42'}).status_code,401)
  self.assertEqual(self.client.post('/admin/poch/tickets',json={'owner':'99'},headers=self.auth).status_code,403)
 def test_one_use_login_creates_existing_admin_session(self):
  token=self.issue().json['ticket'];r=self.login(token);self.assertEqual(r.status_code,200)
  state=self.client.get('/check').json;self.assertIn('csrf',state);self.assertIn(state['sid'],self.app.extensions['admin_sessions'])
  self.assertEqual(self.login(token).status_code,401)
  self.assertIn('HttpOnly',r.headers['Set-Cookie']);self.assertIn('Secure',r.headers['Set-Cookie'])
 def test_wrong_origin_does_not_consume_ticket(self):
  token=self.issue().json['ticket'];self.assertEqual(self.login(token,{'Origin':'https://evil.example'}).status_code,403)
  self.assertEqual(self.login(token).status_code,200)
 def test_expiry_and_latest_only(self):
  old=self.issue().json['ticket'];new=self.issue().json['ticket'];self.assertEqual(self.login(old).status_code,401)
  with patch('poch_admin.time.monotonic',return_value=10**15):self.assertEqual(self.login(new).status_code,401)
 def test_rate_limit_and_request_size(self):
  for _ in range(10):self.assertEqual(self.issue().status_code,200)
  self.assertEqual(self.issue().status_code,429)
  self.assertEqual(self.client.post('/admin/poch/session',data='x'*3000,headers=self.origin).status_code,400)
 def test_missing_config_fails_closed(self):
  app=Flask('unconfigured');install(app,'','');self.assertEqual(app.test_client().post('/admin/poch/tickets').status_code,503)
