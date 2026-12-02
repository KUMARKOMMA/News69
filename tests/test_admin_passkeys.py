"""Exercise WebAuthn with a generated credential and Flask's actual sign-in routes."""
import hashlib
import json
import struct
import unittest
from unittest.mock import patch

import cbor2
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from flask import jsonify
from webauthn.helpers import bytes_to_base64url
from werkzeug.security import generate_password_hash

from app import create_app
from services.admin_passkeys import owner_handle


class AdminPasskeyTests(unittest.TestCase):
    def setUp(self):
        self.origin = 'https://news69.online'
        self.rp_hash = hashlib.sha256(b'news69.online').digest()
        self.app = create_app({'TESTING': True, 'ADMIN_ORIGIN': self.origin,
                               'NEWS69_CLOUDFLARE_ADMIN': True,
                               'NEWS69_ADMIN_PASSWORD_HASH': generate_password_hash('example-test-password')})
        self.owner = self.app.test_client()
        self.phone = self.app.test_client()
        self.records = []
        self.private = ec.generate_private_key(ec.SECP256R1())
        self.credential_id = b'news69-test-credential'

    def post(self, browser, path, token, payload):
        return browser.post(path, base_url=self.origin, json=payload,
                            headers={'Origin': self.origin, 'X-CSRF-Token': token})

    def login_token(self, browser):
        response = browser.get('/admin/login', base_url=self.origin)
        self.assertEqual(response.status_code, 200)
        with browser.session_transaction(base_url=self.origin) as cookie:
            return cookie['password_login_csrf']

    def owner_login(self):
        token = self.login_token(self.owner)
        result = self.post(self.owner, '/admin/api/password-session', token, {'password': 'example-test-password'})
        self.assertEqual(result.status_code, 200)
        with self.owner.session_transaction(base_url=self.origin) as cookie:
            return cookie['csrf']

    def worker_store(self, action, origin, *, payload, method):
        self.assertEqual(action, 'passkey-store')
        self.assertEqual(origin, self.origin)
        if method == 'GET':
            return jsonify(credentials=self.records, revision='example-revision')
        if payload['action'] == 'register':
            self.records.append(payload['credential'])
        elif payload['action'] == 'counter':
            self.records[0]['counter'] = payload['counter']
        else:
            self.records.clear()
        return jsonify(ok=True)

    def credential(self, mode, challenge, *, verified=True, counter=0):
        public = self.private.public_key().public_numbers()
        cose = {1: 2, 3: -7, -1: 1, -2: public.x.to_bytes(32, 'big'), -3: public.y.to_bytes(32, 'big')}
        create = mode == 'register'
        client = json.dumps({'type': 'webauthn.create' if create else 'webauthn.get',
                             'origin': self.origin, 'challenge': challenge}).encode()
        flags = 0x01 | (0x04 if verified else 0) | (0x40 if create else 0)
        auth = self.rp_hash + struct.pack('>BI', flags, counter)
        response = {'clientDataJSON': bytes_to_base64url(client)}
        if create:
            auth += bytes(16) + struct.pack('>H', len(self.credential_id)) + self.credential_id + cbor2.dumps(cose)
            response['attestationObject'] = bytes_to_base64url(cbor2.dumps({'fmt': 'none', 'attStmt': {}, 'authData': auth}))
        else:
            signature = self.private.sign(auth + hashlib.sha256(client).digest(), ec.ECDSA(hashes.SHA256()))
            response.update(authenticatorData=bytes_to_base64url(auth), signature=bytes_to_base64url(signature),
                            userHandle=bytes_to_base64url(owner_handle))
        identifier = bytes_to_base64url(self.credential_id)
        return {'id': identifier, 'rawId': identifier, 'type': 'public-key', 'response': response}

    def passkey_payload(self, mode, browser, token, **kwargs):
        path = '/admin/api/passkeys/' + mode + '/options'
        response = self.post(browser, path, token, {})
        self.assertEqual(response.status_code, 200, response.get_json())
        options = response.get_json()
        return {'id': options['id'], 'credential': self.credential(mode, options['publicKey']['challenge'], **kwargs)}

    def test_enrollment_and_phone_login_require_user_verification_and_reject_replay(self):
        paths = '/admin/api/passkeys/'
        phone_token = self.login_token(self.phone)
        self.assertEqual(self.post(self.phone, paths + 'register/options', phone_token, {}).status_code, 401)
        phone_token = self.login_token(self.phone)
        self.assertEqual(self.post(self.phone, paths + 'login/options', 'invalid', {}).status_code, 403)
        owner_token = self.owner_login()
        with patch('services.admin_passkeys.worker_response', side_effect=self.worker_store):
            credential = self.passkey_payload('register', self.owner, owner_token)
            self.assertEqual(self.post(self.owner, paths + 'register/verify', owner_token, credential).status_code, 200)
            self.assertEqual(len(self.records), 1)

            unverified = self.passkey_payload('login', self.phone, phone_token, verified=False)
            self.assertEqual(self.post(self.phone, paths + 'login/verify', phone_token, unverified).status_code, 401)
            assertion = self.passkey_payload('login', self.phone, phone_token, counter=1)
            self.assertEqual(self.post(self.phone, paths + 'login/verify', phone_token, assertion).status_code, 200)
            self.assertEqual(self.records[0]['counter'], 1)
            self.assertTrue(self.phone.get('/admin/links', base_url=self.origin).location.endswith('#links'))
            self.assertEqual(self.post(self.phone, paths + 'login/verify', phone_token, assertion).status_code, 403)
            self.assertEqual(self.post(self.owner, paths + 'revoke', owner_token, {}).status_code, 200)
            self.assertFalse(self.records)
            self.assertFalse(self.phone.get('/admin/links', base_url=self.origin).location.endswith('#links'))

    def test_admin_app_manifest_is_only_advertised_in_admin(self):
        manifest = self.owner.get('/static/admin-app.webmanifest', base_url=self.origin)
        self.assertEqual(manifest.status_code, 200)
        self.assertEqual(manifest.get_json()['start_url'], '/admin/login')
        self.assertEqual(manifest.get_json()['scope'], '/admin/')
        self.assertEqual(manifest.get_json()['display'], 'standalone')
        manifest.close()
        self.assertIn(b'admin-app.webmanifest', self.owner.get('/admin/login', base_url=self.origin).data)
        self.assertNotIn(b'admin-app.webmanifest', self.owner.get('/', base_url=self.origin).data)
