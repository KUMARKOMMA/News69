"""Public double-opt-in routes, authenticated owner controls and a separate email task."""
import hashlib
import hmac
import secrets
from threading import Lock
from time import monotonic
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from uuid import uuid4
from flask import Blueprint, Response, current_app, jsonify, render_template, request, session
from werkzeug.exceptions import BadRequest, Forbidden, ServiceUnavailable, Unauthorized
from admin import owner, csrf, origin
from services.email_digest import EmailDigestService, email_address, fingerprint
from services.email_provider import EmailConfigurationError
from dashboard_pages import ORIGIN

email=Blueprint('email_digest',__name__)
GENERIC='If this address is eligible, a confirmation email will arrive. Please check your inbox and spam folder.'
WORKER = 'https://news69-worker.kommasvjc.workers.dev'
WORKER_EMAIL_ROUTES = {
    ('GET', '/api/email/form'),
    ('POST', '/api/email/subscribe'),
    ('POST', '/api/email/confirm'),
    ('POST', '/api/email/unsubscribe'),
}


@email.before_request
def cloudflare_public_email():
    if (request.method, request.path) not in WORKER_EMAIL_ROUTES:
        return None
    if request.host.split(':', 1)[0].lower() != ORIGIN.removeprefix('https://') or not current_app.config.get('NEWS69_CLOUDFLARE_ADMIN'):
        return None

    url = WORKER + request.full_path.removesuffix('?')
    headers = {'Accept': 'application/json', 'User-Agent': 'News69-Kumar2/1.0'}
    data = None
    if request.method == 'POST':
        one_click = request.path.endswith('/unsubscribe') and 'token' in request.args
        if not one_click and request.headers.get('Origin') != ORIGIN:
            raise Forbidden('Origin rejected')
        if request.headers.get('Origin') == ORIGIN:
            headers['Origin'] = WORKER
        cookie = request.cookies.get('__Host-news69_email', '')
        if cookie:
            headers['Cookie'] = '__Host-news69_email=' + cookie
        headers['X-CSRF-Token'] = request.headers.get('X-CSRF-Token', '')
        if request.content_type:
            headers['Content-Type'] = request.content_type
        request.max_content_length = 4096
        data = request.get_data()

    try:
        upstream = urlopen(Request(url, data=data, headers=headers, method=request.method), timeout=8)
    except HTTPError as error:
        upstream = error
    except (URLError, OSError):
        raise ServiceUnavailable('Email service temporarily unavailable') from None
    with upstream:
        content_type = upstream.headers.get('Content-Type', '')
        if not content_type.startswith('application/json'):
            raise ServiceUnavailable('Email service temporarily unavailable')
        response = Response(upstream.read(), status=upstream.status, content_type=content_type)
        if cookie := upstream.headers.get('Set-Cookie'):
            response.headers['Set-Cookie'] = cookie
        if retry_after := upstream.headers.get('Retry-After'):
            response.headers['Retry-After'] = retry_after
        return response


def service():return current_app.extensions['email_digest']


def public_csrf():
    origin()
    expected=session.get('email_form_csrf','')
    supplied=request.headers.get('X-CSRF-Token','')
    if not expected or not supplied or not hmac.compare_digest(supplied.encode(),expected.encode()):
        raise Forbidden('Refresh the email form and try again')


def body():
    if request.content_length is None or request.content_length>2048:raise BadRequest('Invalid email request')
    value=request.get_json(silent=True)
    if not isinstance(value,dict):raise BadRequest('Supply a JSON object')
    return value


def task_auth():
    secret=current_app.config.get('EMAIL_TASK_SECRET','')
    supplied=request.headers.get('Authorization','')
    if len(secret)<32:raise ServiceUnavailable('The email scheduler is not configured')
    if len(supplied)>300 or not hmac.compare_digest(supplied.encode(),('Bearer '+secret).encode()):raise Unauthorized()


@email.get('/email/privacy')
def email_privacy():
    return render_template('email/privacy.html')


@email.get('/api/email/form')
def form_config():
    session.setdefault('email_form_csrf',secrets.token_urlsafe(32))
    svc=service()
    return jsonify(csrf=session['email_form_csrf'],available=svc.provider.live_ready() and not svc.requirements())


@email.post('/api/email/subscribe')
def subscribe():
    public_csrf();data=body();svc=service()
    if data.get('consent') is not True:raise BadRequest('Tick the consent checkbox to subscribe')
    try:address=email_address(data.get('email'))
    except ValueError as error:raise BadRequest(str(error)) from None
    if not svc.provider.live_ready() or svc.requirements():raise ServiceUnavailable('Email signup is not available yet')
    if data.get('website'):return jsonify(message=GENERIC),202
    try:
        svc.provider.verify()
        identity=(request.remote_addr or 'unknown').encode()
        actor=hmac.new(current_app.config['EMAIL_TOKEN_SECRET'].encode(),identity,hashlib.sha256).hexdigest()
        svc.subscribe(address,actor)
    except EmailConfigurationError:raise ServiceUnavailable('Email signup is temporarily unavailable') from None
    svc.start()
    return jsonify(message=GENERIC),202


@email.get('/email/confirm')
def confirmation_page():
    session.setdefault('email_form_csrf',secrets.token_urlsafe(32))
    return render_template('email/action.html',action='confirm',csrf_token=session['email_form_csrf'])


@email.get('/email/unsubscribe')
def unsubscribe_page():
    session.setdefault('email_form_csrf',secrets.token_urlsafe(32))
    return render_template('email/action.html',action='unsubscribe',csrf_token=session['email_form_csrf'])


@email.post('/api/email/confirm')
def confirm():
    public_csrf();token=body().get('token','')
    if not isinstance(token,str) or not 32<=len(token)<=256:raise BadRequest('This confirmation link is invalid or expired')
    result=service().storage('confirm',{'token_hash':fingerprint(token)})
    return jsonify(ok=bool(result.get('ok')),message='Your subscription is confirmed. You can unsubscribe at any time.' if result.get('ok') else 'This link is expired or already used. You may request a fresh confirmation from Latest News.')


@email.post('/api/email/unsubscribe')
def unsubscribe():
    # RFC 8058 one-click POSTs are authorized by the unguessable token, not an owner session.
    token=request.args.get('token')
    if token is None:
        public_csrf();token=body().get('token','')
    if isinstance(token,str) and 32<=len(token)<=256:
        service().storage('unsubscribe',{'token_hash':fingerprint(token)})
    return jsonify(ok=True,message='You are unsubscribed. No further digests will be sent.')


@email.post('/api/email/webhook')
def webhook():
    secret=current_app.config.get('EMAIL_WEBHOOK_SECRET','')
    supplied=request.headers.get('Authorization','')
    if len(secret)<32 or len(supplied)>300 or not hmac.compare_digest(supplied.encode(),('Bearer '+secret).encode()):raise Unauthorized()
    request.max_content_length=65536
    values=request.get_json(silent=True)
    if isinstance(values,dict):values=[values]
    if not isinstance(values,list) or len(values)>100:raise BadRequest('Invalid provider events')
    for value in values:
        if not isinstance(value,dict):raise BadRequest('Invalid provider event')
        service().storage('webhook',value)
    return jsonify(ok=True)


@email.post('/api/tasks/send-digest')
def email_task():
    task_auth()
    if not service().provider.live_ready() or service().requirements():
        return jsonify(status='paused',reason='Live email delivery is not enabled or configured'),503
    return jsonify(service().start()),202


@email.get('/api/tasks/send-digest/status')
def email_task_status():
    task_auth();return jsonify(service().worker_state)


@email.get('/admin/api/email')
def owner_status():
    owner();return jsonify(service().owner_status())


@email.post('/admin/api/email/settings')
def owner_settings():
    csrf();data=body()
    return jsonify(service().storage('settings',data))


@email.post('/admin/api/email/check')
def owner_check():
    csrf()
    try:service().provider.verify(owner_test=True)
    except EmailConfigurationError as error:return jsonify(ok=False,note=str(error)),409
    return jsonify(ok=True,note='Brevo free plan, sender and owner address verified.',state=service().owner_status())


@email.get('/admin/api/email/preview')
def owner_preview():
    owner();kind=request.args.get('kind','digest')
    if kind not in ('digest','confirmation'):raise BadRequest('Invalid preview type')
    slot=request.args.get('slot','evening')
    if slot not in ('morning','evening'):raise BadRequest('Invalid digest slot')
    output=request.args.get('format','html')
    if output not in ('html','text'):raise BadRequest('Invalid preview format')
    html,data=service().preview(kind,slot_id=slot)
    if output=='text' and kind=='digest':
        from services.email_digest import formatted_time
        zone=data.get('timezone','Asia/Kolkata')
        lines=['Complete '+slot+' digest preview — no email sent',
               'Published from '+formatted_time(data.get('window_start'),zone)+' to '+formatted_time(data.get('window_end'),zone)+' (end exclusive)', '']
        for item in data.get('items',[]):
            lines.extend([item['headline'],item['source']+' · '+formatted_time(item.get('published_at'),zone),item.get('summary',''),item['url'],''])
        return '\n'.join(lines),200,{'Content-Type':'text/plain; charset=utf-8'}
    return html,200,{'Content-Type':'text/html; charset=utf-8'}


@email.post('/admin/api/email/test')
def owner_test():
    csrf();data=body();svc=service()
    if not svc.provider.live_ready() or svc.requirements():raise ServiceUnavailable('Live delivery is locked. No test email was sent.')
    try:svc.provider.verify(owner_test=True)
    except EmailConfigurationError as error:return jsonify(ok=False,note=str(error)),409
    request_id=data.get('request_id')
    if not isinstance(request_id,str):raise BadRequest('Invalid test request')
    slot=data.get('slot_id','evening')
    if slot not in ('morning','evening'):raise BadRequest('Invalid digest slot')
    queued=svc.storage('test',{'recipient':current_app.config['EMAIL_OWNER_EMAIL'],'request_id':request_id,'brand':svc.brand(),'slot_id':slot})
    svc.start()
    return jsonify(**queued,note='Owner test queued. It counts against the sending allowance.'),202


def install_email(app):
    app.extensions['email_digest']=EmailDigestService(app)
    app.register_blueprint(email)

