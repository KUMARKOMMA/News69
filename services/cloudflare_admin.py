"""Forward the owner dashboard to the authenticated News69 Worker on Cloudflare."""
from http.cookies import CookieError, SimpleCookie
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener

from flask import Response, jsonify, render_template, request
from werkzeug.exceptions import BadRequest, Forbidden, ServiceUnavailable

WORKER = 'https://news69-worker.kommasvjc.workers.dev'
COOKIES = {
    '__Host-news69_admin': '__Host-news69_cf_admin',
    '__Host-news69_login': '__Host-news69_cf_login',
}
READS = {'login-config', 'state', 'status', 'backup', 'sources/health', 'telegram',
         'telegram/source', 'publishing', 'email', 'email/preview', 'migration/status'}
WRITES = {'password-session', 'session', 'logout', 'state', 'source-test', 'sources/check',
          'telegram', 'telegram/source', 'telegram/source-test', 'publishing',
          'email/settings', 'email/check', 'email/test', 'email/webhook-setup'}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def worker_response(action, admin_origin):
    headers = {'Accept': 'application/json', 'User-Agent': 'News69-Kumar2/1.0'}
    body = None
    if request.method == 'POST':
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
    if request.args:
        path += '?' + urlencode(list(request.args.items(multi=True)))
    upstream = Request(path, headers=headers, method=request.method, data=body)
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
            login = worker_response('login-config', app.config['ADMIN_ORIGIN'])
            if login.status_code != 200:
                return render_template('admin_password_login.html', login_csrf='', configured=False), login.status_code
            settings = login.get_json(silent=True)
            if not isinstance(settings, dict):
                raise ServiceUnavailable('Owner dashboard backend unavailable')
            page = Response(render_template('admin_password_login.html',
                                            login_csrf=settings.get('csrf', ''),
                                            configured=settings.get('available') is True),
                            content_type='text/html; charset=utf-8')
            for cookie in login.headers.getlist('Set-Cookie'):
                page.headers.add('Set-Cookie', cookie)
            page.headers['Cache-Control'] = 'no-store'
            return page
        if not request.path.startswith('/admin/api/'):
            return None
        action = request.path.removeprefix('/admin/api/')
        allowed = READS if request.method == 'GET' else WRITES if request.method == 'POST' else ()
        if action not in allowed:
            return jsonify(error={'message': 'Unknown owner operation'}), 404
        if action == 'migration/status':
            state = worker_response('state', app.config['ADMIN_ORIGIN'])
            if state.status_code != 200:
                return state
            from admin import archive_migration_status
            return archive_migration_status(state.get_json()['revision'])
        return worker_response(action, app.config['ADMIN_ORIGIN'])
