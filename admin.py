"""Owner-only control room using one-use Telegram login and persistent storage."""
import hashlib
import hmac
import secrets
import json
from urllib.error import URLError
from urllib.request import urlopen
import time
from datetime import timedelta
from dataclasses import asdict
from flask import Blueprint, current_app, jsonify, redirect, render_template, request, session, url_for
from werkzeug.exceptions import Unauthorized, Forbidden, BadRequest, TooManyRequests
from services.admin_settings import bridge, default_sources, BOT_ORIGIN
from services.feed_security import fetch_managed_feed, public_target
from services.news import parse_feed
from feeds import Feed
from legal import PAGES

admin=Blueprint('admin',__name__,url_prefix='/admin')


def owner():
    now=time.time()
    sessions=current_app.extensions['admin_sessions']
    if session.get('owner_until',0)<now or sessions.get(session.get('sid',''),0)<now:
        session.clear();raise Unauthorized('Sign in to the News 69 admin dashboard')

    if session.get('auth_method') == 'password':
        password_hash = current_app.config.get('NEWS69_ADMIN_PASSWORD_HASH', '')
        version = hashlib.sha256(password_hash.encode()).hexdigest()
        if not password_hash or not hmac.compare_digest(session.get('password_version', ''), version):
            session.clear()
            raise Unauthorized('Your password changed. Sign in again.')


def start_owner_session(**details):
    session.clear()
    session.permanent = True
    now = time.time()
    expiry = now + 1800
    sessions = current_app.extensions['admin_sessions']
    for key, until in list(sessions.items()):
        if until < now:
            sessions.pop(key, None)
    if len(sessions) >= 16:
        sessions.pop(next(iter(sessions)))
    sid = secrets.token_urlsafe(24)
    sessions[sid] = expiry
    session.update(owner_until=expiry, csrf=secrets.token_urlsafe(32), sid=sid, **details)
    return jsonify(ok=True, redirect=url_for('admin.page'))


def origin():
    if request.headers.get('Origin')!=current_app.config['ADMIN_ORIGIN']:raise Forbidden('Origin rejected')


def csrf():
    owner();origin()
    supplied=request.headers.get('X-CSRF-Token','')
    if not supplied or not hmac.compare_digest(supplied,session.get('csrf','')):raise Forbidden('Invalid request token')


def body():
    data=request.get_json(silent=True)
    if not isinstance(data,dict):raise BadRequest('Supply a JSON object')
    return data


def composed(value):
    return {**value,'sources':default_sources() if value['sources'] is None else value['sources'],
            'policies':{key:value.get('policies',{}).get(key,'\n\n'.join([page['title'],page['intro']]+[heading+'\n'+'\n\n'.join(paragraphs) for heading,paragraphs in page['sections']])) for key,page in PAGES.items()}}


@admin.get('')
@admin.get('/')
def page():
    return render_template('admin.html', login_url=current_app.config.get('NEWS69_BOT_ORIGIN', BOT_ORIGIN) + '/owner/news69-login',
                           links_enabled=True, owner_app=True)


@admin.get('/links', strict_slashes=False)
def links_page():
    try:
        owner()
    except Unauthorized:
        response = redirect(url_for('admin.page'))
    else:
        response = redirect(url_for('admin.page') + '#links')
    response.headers['X-Robots-Tag'] = 'noindex, nofollow'
    return response


@admin.route('/api/links', methods=['GET', 'POST'])
def links_api():
    from services.cloudflare_admin import worker_response
    if request.method == 'POST':
        csrf()
    else:
        owner()
        if request.method == 'HEAD':
            return ''
    response = worker_response('links', current_app.config['ADMIN_ORIGIN'])
    response.headers['X-Robots-Tag'] = 'noindex, nofollow'
    return response


@admin.post('/api/session')
def login():
    origin()
    limiter=current_app.extensions['admin_login_limit']
    now=time.monotonic()
    # Global bound avoids trusting forwarded IP headers and includes invalid tickets.
    while limiter and limiter[0]<now-60:limiter.pop(0)
    if len(limiter)>=30:raise TooManyRequests('Please wait a minute before retrying sign-in')
    limiter.append(now)
    token=body().get('ticket')
    if not isinstance(token,str) or not 20<=len(token)<=128:raise Unauthorized('Invalid owner ticket')
    bridge(current_app.config,'session',method='POST',payload={'ticket':token})
    return start_owner_session()

@admin.post('/api/logout')
def logout():
    csrf();current_app.extensions['admin_sessions'].pop(session.get('sid',''),None);session.clear();return jsonify(ok=True)


@admin.get('/api/state')
def state():
    owner()
    value=bridge(current_app.config,'state')
    current_app.extensions['site_settings'].accept(value)
    return jsonify(**composed(value),csrf=session['csrf'],ai_available=bool(current_app.config.get('GEMINI_API_KEY')))


@admin.post('/api/state')
def save():
    csrf();data=body()
    # Validate network destinations before they become eligible for feed fetching.
    sources=data.get('sources')
    if not isinstance(sources,list) or len(sources)>40:raise BadRequest('Use at most 40 news sources')
    for source in sources:
        if not isinstance(source,dict):raise BadRequest('Invalid source')
        try:
            public_target(source.get('url',''))
            if source.get('fallback_url'):public_target(source['fallback_url'])
        except Exception:raise BadRequest('Source URL must resolve only to public HTTPS addresses') from None
    value=bridge(current_app.config,'state',method='POST',payload=data)
    current_app.extensions['site_settings'].accept(value)
    return jsonify(**composed(value),csrf=session['csrf'],ai_available=bool(current_app.config.get('GEMINI_API_KEY')))


@admin.post('/api/source-test')
def source_test():
    csrf();data=body();url=data.get('url','')
    if not isinstance(url,str) or len(url)>1200:raise BadRequest('Invalid feed URL')
    source=Feed('check','Feed check',url,'Macro',publisher_domain=data.get('publisher_domain',''),via_google=data.get('via_google') is True,managed=True)
    try:
        items=parse_feed(fetch_managed_feed(url),source)
        return jsonify(ok=True,count=len(items),sample=items[0]['headline'],note='Usable recent RSS/Atom entries found. Check the publisher’s reuse terms before enabling.')
    except Exception as error:
        current_app.logger.warning('Owner feed test failed (%s)',type(error).__name__)
        return jsonify(ok=False,note='Could not read a usable public RSS/Atom feed. Check the URL, access restrictions and whether recent stories are available.'),422


@admin.get('/api/telegram')
def telegram_state():
    owner();return jsonify(bridge(current_app.config,'telegram'))


@admin.post('/api/telegram')
def telegram_change():
    csrf();return jsonify(bridge(current_app.config,'telegram',method='POST',payload=body()))


@admin.get('/api/status')
def status():
    owner()
    services=current_app.extensions['market_services']
    return jsonify(services={name:services[name].health() for name in ('news','quotes','events','telegram')},
                   settings_revision=current_app.extensions['site_settings'].value['revision'])


@admin.post('/api/sources/check')
def check_sources():
    csrf()
    news = current_app.extensions['market_services']['news']
    return jsonify(news.fast_snapshot(force=True)), 202


@admin.get('/api/sources/health')
def source_health():
    owner()
    news = current_app.extensions['market_services']['news']
    payload = news.cache.get(news.key, allow_stale=True) or {}
    return jsonify(sources=payload.get('sources', []), refreshing=bool(payload.get('refreshing')))


@admin.get('/api/telegram/source')
def telegram_source():
    owner()
    value = bridge(current_app.config, 'telegram')
    return jsonify(value.get('source', {'channel':'news69k','revision':0,'can_change':False}))


@admin.post('/api/telegram/source-test')
def test_telegram_source():
    csrf()
    data = body()
    return jsonify(bridge(current_app.config, 'telegram', method='POST',
                          payload={'action':'source_test','channel':data.get('channel')}))


@admin.post('/api/telegram/source')
def save_telegram_source():
    csrf()
    data = body()
    value = bridge(current_app.config, 'telegram', method='POST',
                   payload={'action':'source','channel':data.get('channel'),'revision':data.get('revision')})
    current_app.extensions['market_cache'].delete('telegram')
    return jsonify(value)


@admin.get('/api/backup')
def backup():
    owner();value=composed(bridge(current_app.config,'state'))
    result=jsonify(format='news69-admin-backup-v1',config={k:value[k] for k in ('sources','settings','policies')})
    result.headers['Content-Disposition']='attachment; filename="news69-settings-backup.json"'
    return result


def init_admin(app):
    secret=app.config.get('NEWS69_ADMIN_BRIDGE_SECRET','')
    app.secret_key=hashlib.sha256((secret+':news69-admin-session').encode()).digest() if len(secret)>=32 else secrets.token_bytes(32)
    app.config.update(SESSION_COOKIE_NAME='__Host-news69_admin',SESSION_COOKIE_SECURE=True,
                      SESSION_COOKIE_HTTPONLY=True,SESSION_COOKIE_SAMESITE='Strict',SESSION_COOKIE_PATH='/',
                      PERMANENT_SESSION_LIFETIME=timedelta(minutes=30))
    app.extensions['admin_login_limit']=[]
    app.extensions['admin_sessions']={}
    app.register_blueprint(admin)
    from services.telegram_publishing import publishing
    app.register_blueprint(publishing)
    from direct_admin import install_direct_admin
    install_direct_admin(app)
    from services.admin_passkeys import install_admin_passkeys
    install_admin_passkeys(app)




@admin.get('/api/migration/status')
def migration_status():
    owner()
    settings = bridge(current_app.config, 'state')
    return archive_migration_status(settings['revision'])


def archive_migration_status(revision):
    archive = current_app.extensions['news_history'].query({'limit': '1'})
    # Read only aggregate metadata. The original deploy URL does not follow domain cutovers.
    source_url = 'https://6b0b059cc9c029e98d1c300e--newss69.netlify.app/api/news/history?limit=1'
    try:
        with urlopen(source_url, timeout=8) as response:
            original = json.load(response).get('total')
    except (OSError, URLError, ValueError):
        original = None
    return jsonify(legacy_archive_total=original, archive_total=archive['total'],
                   settings_revision=revision,
                   private_backend='cloudflare' if current_app.config.get('NEWS69_CLOUDFLARE_ADMIN') else 'bot')
