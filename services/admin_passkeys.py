"""Origin-bound WebAuthn for the News69 owner account."""
import hashlib
import hmac
import json
import secrets
import time
from collections import deque
from threading import Lock
from urllib.parse import urlsplit

from flask import Blueprint, current_app, jsonify, request, session
from webauthn import (
    generate_authentication_options, generate_registration_options,
    options_to_json, verify_authentication_response, verify_registration_response,
)
from webauthn.helpers import base64url_to_bytes, bytes_to_base64url
from webauthn.helpers.exceptions import WebAuthnException
from webauthn.helpers.structs import (
    AuthenticatorSelectionCriteria, PublicKeyCredentialDescriptor,
    ResidentKeyRequirement, UserVerificationRequirement,
)
from werkzeug.exceptions import BadRequest, Conflict, Forbidden, ServiceUnavailable, TooManyRequests, Unauthorized

from admin import body, csrf, origin, start_owner_session
from services.cloudflare_admin import worker_response

bp = Blueprint('admin_passkeys', __name__, url_prefix='/admin/api/passkeys')
verification = UserVerificationRequirement.REQUIRED
challenge_seconds = 120
owner_handle = hashlib.sha256(b'news69:owner-passkey:v1').digest()


class PendingChallenges:
    def __init__(self):
        self.lock = Lock()
        self.pending = {}
        self.attempts = deque()

    def start(self, purpose, binding):
        now = time.monotonic()
        with self.lock:
            self.pending = {key: value for key, value in self.pending.items() if value[1] > now}
            while self.attempts and self.attempts[0] <= now - 60:
                self.attempts.popleft()
            if len(self.attempts) >= 20:
                raise TooManyRequests('Too many passkey attempts. Try again shortly.')
            self.attempts.append(now)
            identifier = secrets.token_urlsafe(24)
            challenge = secrets.token_bytes(32)
            self.pending[(purpose, binding)] = (identifier, now + challenge_seconds, challenge)
            return identifier, challenge

    def consume(self, purpose, binding, identifier):
        with self.lock:
            key = (purpose, binding)
            value = self.pending.get(key)
            if not value or value[1] <= time.monotonic() or value[0] != identifier:
                raise BadRequest('This passkey request expired. Start again.')
            del self.pending[key]
            return value[2]


def install_admin_passkeys(app):
    app.extensions['admin_passkey_challenges'] = PendingChallenges()
    app.extensions['admin_passkey_store_lock'] = Lock()
    app.extensions['admin_passkey_sessions'] = set()
    app.register_blueprint(bp)


def settings():
    expected = current_app.config['ADMIN_ORIGIN']
    return expected, urlsplit(expected).hostname


def account_binding(enrolling=False):
    if enrolling:
        csrf()
        if session.get('auth_method') == 'passkey':
            raise Forbidden('Sign in with your password or Telegram to manage passkeys.')
        return session['sid']
    origin()
    expected = session.get('password_login_csrf', '')
    token = request.headers.get('X-CSRF-Token', '')
    if not expected or not token or not hmac.compare_digest(token.encode(), expected.encode()):
        raise Forbidden('Reopen the admin sign-in page and try again.')
    return expected


def store(payload=None):
    response = worker_response('passkey-store', current_app.config['ADMIN_ORIGIN'],
                               payload=payload, method='GET' if payload is None else 'POST')
    if response.status_code == 409:
        raise Conflict('Your passkeys changed. Start again.')
    value = response.get_json(silent=True)
    if response.status_code != 200 or not isinstance(value, dict):
        raise ServiceUnavailable('Passkey storage is temporarily unavailable.')
    return value


def get_credentials():
    value = store()
    if not isinstance(value.get('credentials'), list):
        raise ServiceUnavailable('Passkey storage is temporarily unavailable.')
    return value


def options_response(purpose, binding, make_options):
    pending = current_app.extensions['admin_passkey_challenges']
    identifier, challenge = pending.start(purpose, binding)
    options = make_options(challenge)
    return jsonify(id=identifier, publicKey=json.loads(options_to_json(options)))


def challenge_response(purpose, binding):
    request.max_content_length = 24_000
    data = body()
    if not isinstance(data.get('id'), str) or not isinstance(data.get('credential'), dict):
        raise BadRequest('Supply a valid passkey response.')
    challenge = current_app.extensions['admin_passkey_challenges'].consume(purpose, binding, data['id'])
    return challenge, data['credential']


@bp.post('/register/options')
def registration_options():
    binding = account_binding(enrolling=True)
    _, rp_id = settings()
    def make_options(challenge):
        credentials = get_credentials()['credentials']
        return generate_registration_options(
            rp_id=rp_id, rp_name='News69 Admin', user_id=owner_handle, user_name='News69 owner',
            challenge=challenge, timeout=challenge_seconds * 1000,
            authenticator_selection=AuthenticatorSelectionCriteria(
                resident_key=ResidentKeyRequirement.REQUIRED, user_verification=verification),
            exclude_credentials=[PublicKeyCredentialDescriptor(id=base64url_to_bytes(item['id']))
                                 for item in credentials],
        )
    return options_response('register', binding, make_options)


@bp.post('/register/verify')
def register_passkey():
    challenge, credential = challenge_response('register', account_binding(enrolling=True))
    expected_origin, rp_id = settings()
    try:
        verified = verify_registration_response(credential=credential, expected_challenge=challenge,
            expected_rp_id=rp_id, expected_origin=expected_origin, require_user_verification=True)
    except (WebAuthnException, ValueError, TypeError):
        raise BadRequest('The passkey could not be verified. Start again.') from None
    with current_app.extensions['admin_passkey_store_lock']:
        store({'action': 'register', 'credential': {'id': bytes_to_base64url(verified.credential_id),
               'public_key': bytes_to_base64url(verified.credential_public_key), 'counter': verified.sign_count}})
    return jsonify(ok=True)


@bp.post('/login/options')
def authentication_options():
    binding = account_binding()
    _, rp_id = settings()
    return options_response('login', binding, lambda challenge: generate_authentication_options(
        rp_id=rp_id, challenge=challenge, timeout=challenge_seconds * 1000, user_verification=verification))


@bp.post('/login/verify')
def authenticate_passkey():
    challenge, credential = challenge_response('login', account_binding())
    identifier = credential.get('id')
    if not isinstance(identifier, str) or not 1 <= len(identifier) <= 1400:
        raise BadRequest('Supply a valid passkey identifier.')
    lock = current_app.extensions['admin_passkey_store_lock']
    if not lock.acquire(blocking=False):
        raise TooManyRequests('Passkey sign-in is busy. Try again shortly.')
    try:
        return verify_owner_assertion(challenge, credential, identifier)
    finally:
        lock.release()


def verify_owner_assertion(challenge, credential, identifier):
    records = get_credentials()
    item = next((record for record in records['credentials'] if record['id'] == identifier), None)
    if not item:
        raise Unauthorized('That passkey is unavailable. Use another sign-in method.')
    expected_origin, rp_id = settings()
    try:
        verified = verify_authentication_response(credential=credential, expected_challenge=challenge,
            expected_rp_id=rp_id, expected_origin=expected_origin, require_user_verification=True,
            credential_public_key=base64url_to_bytes(item['public_key']),
            credential_current_sign_count=item['counter'])
        handle = credential.get('response', {}).get('userHandle')
        if not isinstance(handle, str) or not hmac.compare_digest(base64url_to_bytes(handle), owner_handle):
            raise ValueError('Unexpected owner handle')
    except (WebAuthnException, ValueError, TypeError, AttributeError):
        raise Unauthorized('Could not verify your passkey. Start again.') from None
    if verified.new_sign_count != item['counter']:
        store({'action': 'counter', 'id': item['id'], 'revision': records.get('revision'),
               'counter': verified.new_sign_count})
    response = start_owner_session(auth_method='passkey')
    passkey_sessions = current_app.extensions['admin_passkey_sessions']
    passkey_sessions.intersection_update(current_app.extensions['admin_sessions'])
    passkey_sessions.add(session['sid'])
    return response


@bp.post('/revoke')
def revoke_passkeys():
    account_binding(enrolling=True)
    with current_app.extensions['admin_passkey_store_lock']:
        store({'action': 'revoke'})
        sessions = current_app.extensions['admin_sessions']
        passkey_sessions = current_app.extensions['admin_passkey_sessions']
        for sid in passkey_sessions:
            sessions.pop(sid, None)
        passkey_sessions.clear()
    return jsonify(ok=True)
