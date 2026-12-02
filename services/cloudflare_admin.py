"""Forward the owner dashboard to the authenticated News69 Worker on Cloudflare."""
from http.cookies import CookieError, SimpleCookie
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener

import json
from flask import Response, current_app, jsonify, render_template, request, session
from werkzeug.exceptions import BadRequest, Forbidden, ServiceUnavailable

WORKER = 'https://news69-worker.kommasvjc.workers.dev'
COOKIES = {
    '__Host-news69_admin': '__Host-news69_cf_admin',
    '__Host-news69_login': '__Host-news69_cf_login',
}
READS = {'login-config', 'state', 'status', 'backup', 'sources/health', 'telegram',
         'telegram/source', 'publishing', 'email', 'email/preview', 'migration/status'}
WRITES = {'password-session', 'logout', 'state', 'source-test', 'sources/check',
          'telegram', 'telegram/source', 'telegram/source-test', 'publishing',
          'email/settings', 'email/check', 'email/test', 'email/webhook-setup'}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def worker_response(action, admin_origin, *, payload=None, method=None):
    method = method or request.method
    headers = {'Accept': 'application/json', 'User-Agent': 'News69-Kumar2/1.0'}
    bridge_token = (current_app.config.get('NEWS69_D1_SETTINGS_TOKEN', '')
                    if action == 'state' else current_app.config.get('NEWS69_ADMIN_BRIDGE_SECRET', ''))
    if len(bridge_token) < 32:
        raise ServiceUnavailable('Owner dashboard backend unavailable')
    headers['Authorization'] = 'Bearer ' + bridge_token
    body = None
    if payload is not None:
        body = json.dumps(payload, separators=(',', ':')).encode('utf-8')
        headers.update({'Origin': WORKER, 'Content-Type': 'application/json'})
    elif method == 'POST':
        if request.headers.get('Origin') != admin_origin:
            raise Forbidden('Origin rejected')
        if request.mimetype != 'application/json':
            raise BadRequest('Supply a JSON object')
        request.max_content_length = 2048 if action == 'password-session' else 150000
        body = request.get_data()
        headers.update({'Origin': WORKER, 'Content-Type': 'application/json',
                        'X-CSRF-Token': request.headers.get('X-CSRF-Token', '')})
    cookies = SimpleCookie()
    for upstream_name, local_name in COOKIES.items():
        if local_name in request.cookies:
            cookies[upstream_name] = request.cookies[local_name]
    if cookies:
        headers['Cookie'] = cookies.output(header='', sep=';').strip()
    path = WORKER + '/admin/api/' + action
    if request.args and action != 'passkey-store':
        path += '?' + urlencode(list(request.args.items(multi=True)))
    upstream = Request(path, headers=headers, method=method, data=body)
    try:
        try:
            stream = build_opener(NoRedirect()).open(upstream, timeout=12)
        except HTTPError as error:
            stream = error
        with stream:
            payload = stream.read(4 * 1024 * 1024 + 1)
            if len(payload) > 4 * 1024 * 1024 or 300 <= stream.status < 400:
                raise ServiceUnavailable('Owner dashboard backend unavailable')
            response = Response(payload, status=stream.status,
                                content_type=stream.headers.get('Content-Type','application/json'))
            if action == 'backup' and stream.status == 200:
                response.headers['Content-Disposition'] = 'attachment; filename="news69-settings-backup.json"'
            if action == 'state' and stream.status == 200:
                value = json.loads(payload)
                if isinstance(value, dict):
                    if request.method == 'POST' and isinstance(value.get('settings'), dict):
                        current_app.extensions['site_settings'].accept(value)
                    value['csrf'] = session.get('csrf', '')
                    response.set_data(json.dumps(value, separators=(',', ':')))
            for raw in stream.headers.get_all('Set-Cookie', []):
                parsed = SimpleCookie()
                parsed.load(raw)
                for name, item in parsed.items():
                    if name in COOKIES:
                        age = min(int(item['max-age']), 1800)
                        response.set_cookie(COOKIES[name], item.value, max_age=age, secure=True,
                                            httponly=True, samesite='Strict', path='/')
            response.headers['Cache-Control'] = 'no-store'
            return response
    except (URLError, OSError, CookieError, ValueError) as error:
        raise ServiceUnavailable('Owner dashboard backend unavailable') from error


def install_cloudflare_admin(app):
    @app.before_request
    def cloudflare_admin():
        if not app.config.get('NEWS69_CLOUDFLARE_ADMIN'):
            return None
        if request.path.rstrip('/') == '/admin/login' and request.method == 'GET':
            return None
        if not request.path.startswith('/admin/api/'):
            return None
        action = request.path.removeprefix('/admin/api/')
        # The local login route exchanges the bot's one-time ticket before a session exists.
        if action in {'login-config', 'password-session', 'session', 'logout', 'links'} or action.startswith('passkeys/'):
            return None
        allowed = READS if request.method == 'GET' else WRITES if request.method == 'POST' else ()
        if action not in allowed:
            return jsonify(error={'message': 'Unknown owner operation'}), 404
        from admin import csrf, owner
        if request.method == 'GET':
            owner()
        elif request.method == 'POST':
            csrf()
        if action == 'migration/status':
            state = worker_response('state', app.config['ADMIN_ORIGIN'])
            if state.status_code != 200:
                return state
            from admin import archive_migration_status
            return archive_migration_status(state.get_json()['revision'])
        return worker_response(action, app.config['ADMIN_ORIGIN'])
