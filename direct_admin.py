"""Website-only password sign-in for the existing owner dashboard."""
import hashlib
import hmac
import secrets
import time
from threading import Lock
from flask import Blueprint, current_app, jsonify, redirect, render_template, request, session, url_for
from werkzeug.exceptions import BadRequest, Forbidden, ServiceUnavailable, TooManyRequests, Unauthorized
from werkzeug.security import check_password_hash
from admin import origin, owner


def install_direct_admin(app):
    bp = Blueprint('direct_admin', __name__, url_prefix='/admin')
    attempts = []
    lock = Lock()

    @bp.get('/login', strict_slashes=False)
    def login_page():
        try:
            owner()
            return redirect(url_for('admin.page'))
        except Unauthorized:
            pass
        token = secrets.token_urlsafe(32)
        session['password_login_csrf'] = token
        return render_template('admin_password_login.html', login_csrf=token,
                               configured=bool(current_app.config.get('NEWS69_ADMIN_PASSWORD_HASH')))

    @bp.post('/api/password-session')
    def password_session():
        origin()
        supplied = request.headers.get('X-CSRF-Token', '')
        expected = session.get('password_login_csrf', '')
        if not expected or not supplied or not hmac.compare_digest(supplied.encode('utf-8'), expected.encode('utf-8')):
            raise Forbidden('Refresh the sign-in page and try again')
        password_hash = current_app.config.get('NEWS69_ADMIN_PASSWORD_HASH', '')
        if not password_hash:
            raise ServiceUnavailable('Website password sign-in is not configured')
        if request.content_length is None or request.content_length > 2048:
            raise BadRequest('Invalid sign-in request')
        data = request.get_json(silent=True)
        password = data.get('password') if isinstance(data, dict) else None
        if not isinstance(password, str) or not 1 <= len(password) <= 256:
            raise Unauthorized('Incorrect password')
        # One bounded verification at a time protects the small web instance.
        if not lock.acquire(blocking=False):
            raise TooManyRequests('Sign-in busy. Please retry shortly.', retry_after=5)
        try:
            now = time.monotonic()
            attempts[:] = [stamp for stamp in attempts if stamp > now - 900]
            if len(attempts) >= 20 or sum(stamp > now - 60 for stamp in attempts) >= 5:
                raise TooManyRequests('Too many attempts. Wait before trying again.', retry_after=60)
            attempts.append(now)
            try:
                valid = check_password_hash(password_hash, password)
            except (ValueError, TypeError):
                valid = False
            if not valid:
                raise Unauthorized('Incorrect password')
            expiry = time.time() + 1800
            sessions = current_app.extensions['admin_sessions']
            for key, until in list(sessions.items()):
                if until < time.time():
                    sessions.pop(key, None)
            if len(sessions) >= 16:
                sessions.pop(next(iter(sessions)))
            sid = secrets.token_urlsafe(24)
            sessions[sid] = expiry
            session.clear()
            session.permanent = True
            session.update(owner_until=expiry, csrf=secrets.token_urlsafe(32), sid=sid,
                           auth_method='password',
                           password_version=hashlib.sha256(password_hash.encode()).hexdigest())
            return jsonify(ok=True, redirect=url_for('admin.page'))
        finally:
            lock.release()

    app.register_blueprint(bp)
