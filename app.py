"""Single Flask application with web/API blueprints and isolated service state."""

import logging
import secrets
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, build_opener, urlopen
from threading import BoundedSemaphore, Lock, Thread
from time import monotonic
import re
from datetime import datetime
from zoneinfo import ZoneInfo
from collections.abc import Mapping
from flask import Blueprint, Flask, abort, current_app, jsonify, redirect, render_template, request, send_file, g
from werkzeug.exceptions import BadRequest, HTTPException
from config import load_config
from providers.fyers_provider import FyersProvider
from providers.yfinance_provider import YFinanceProvider
from services.cache import MemoryTTLCache
from services.bandwidth import optimize_response
from services.common import now_iso
from services.events import EventsService
from services.news import NewsService, REGIONS
from services.sectors import SECTORS
from services.quotes import QuotesService
from services.summary import SummaryService
from services.weekly import WeeklyService
from services.articles import ArticleSummaryService
from services.article_ai import ArticleAI
from services.telegram import TelegramService
from legal import PAGES, UPDATED, CONTACT
from services.admin_settings import SettingsService, DEFAULT_SETTINGS
from services.history import NewsHistoryService
from admin import init_admin
from services.cloudflare_admin import NoRedirect, install_cloudflare_admin
from services.apk_download import browser_apk
from services.scheduled_news import tasks, ScheduledNewsRefresh
from services.shared_news import SharedNews

web = Blueprint('web', __name__)
api = Blueprint('api', __name__, url_prefix='/api')


def service(name):
    return current_app.extensions['market_services'][name]


def site_values():
    return {**DEFAULT_SETTINGS, **current_app.extensions['site_settings'].value.get('settings', {})}


def tab_locked(tab):
    access = site_values().get('tab_access') or {}
    return access.get('global') is True or (access.get('tabs') or {}).get(tab) is False


def locked_tab_response():
    return jsonify(status='locked', error={'message': 'This section is temporarily unavailable.'}), 423


@web.get('/events/', defaults={'current_tab': 'horizon'})
@web.get('/commodities/', defaults={'current_tab': 'assets'})
@web.get('/', defaults={'current_tab': 'news'})
def index(current_tab):
    news_service = service('news')
    headlines = []
    if current_tab == 'news' and not tab_locked('news'):
        sync_shared_news()
        headlines = news_service.homepage_headlines()
    g.dashboard_nonce = secrets.token_urlsafe(24)
    from dashboard_pages import ORIGIN, PAGES
    return render_template('index.html', dashboard_nonce=g.dashboard_nonce, dashboard_pages=PAGES, current_tab=current_tab, public_origin=ORIGIN, summary_enabled=current_app.config['GEMINI_ENABLED'], article_ai_enabled=current_app.config['ARTICLE_AI_ENABLED'], news_feeds=news_service.feeds, homepage_headlines=headlines)


@web.get('/downloads/News69.apk')
def download_android_apk():
    apk = browser_apk(request.headers.get('User-Agent', ''), current_app.root_path)
    if apk is None:
        abort(404)
    return send_file(
        apk['path'],
        mimetype='application/vnd.android.package-archive',
        as_attachment=True,
        download_name='News69.apk',
    )


@web.get('/googleb49f8518abba544b.html')
def google_site_verification():
    """Serve the owner's exact Search Console proof at its required root URL."""
    return current_app.send_static_file('googleb49f8518abba544b.html')


@web.get('/privacy', defaults={'page': 'privacy'})
@web.get('/terms', defaults={'page': 'terms'})
@web.get('/disclaimer', defaults={'page': 'disclaimer'})
def legal_page(page):
    saved = current_app.extensions['site_settings'].value
    custom = saved.get('policies', {}).get(page)
    if custom and page == 'privacy':
        # Preserve the owner's copy apart from the superseded dashboard claim.
        custom = custom.replace(
            'The current public dashboard has no advertising or third-party analytics scripts and does not set a public visitor login cookie.',
            'The public dashboard may load Google AdSense and does not set a public visitor login cookie.')
    updated = datetime.fromisoformat(saved['audit'][0]['at']).astimezone(ZoneInfo('Asia/Kolkata')).strftime('%d %B %Y') if custom and saved.get('audit') else PAGES[page].get('updated', UPDATED)
    return render_template('legal.html', page=page, document=PAGES[page], pages=PAGES,
                           updated=updated, contact=site_values()['email'], custom_text=custom)


@api.get('/quotes')
def quotes():
    tab = request.args.get('tab')
    kinds = {'markets': 'index', 'assets': 'asset'}
    allowed = {kind for key, kind in kinds.items() if not tab_locked(key)}
    kind = kinds.get(tab)
    if not allowed or (kind and kind not in allowed):
        return locked_tab_response()
    response = shared_snapshot_or_local('quotes', 'quotes', params={'tab': tab} if kind else None)
    if response.status_code != 200 or (kind is None and len(allowed) == len(kinds)):
        return response
    result = response.get_json()
    if isinstance(result.get('quotes'), list):
        result['quotes'] = [quote for quote in result['quotes'] if quote.get('kind') in ({kind} if kind else allowed)]
    return jsonify(result)



@api.get('/news/version')
def news_version():
    """Cheap change detection for open dashboards; never fetch publishers."""
    sync_shared_news()
    metadata = current_app.extensions['market_cache'].inspect('news')
    schedule = current_app.extensions['scheduled_news'].public_status()
    if 'shared_news' in current_app.extensions:
        saved = shared_public_feed('schedule')
        payload = saved.get_json() if saved.status_code == 200 else {}
        row = (payload or {}).get('datasets', {}).get('news')
        schedule = ({**row, 'server_time': payload.get('server_time'), 'timezone': 'Asia/Kolkata'}
                    if row else {'status': 'unknown', 'timezone': 'Asia/Kolkata', 'server_time': now_iso()})
    return jsonify(version=metadata['updated_at'], photos_enabled=site_values().get('rss_images_enabled', True),
                   news_alerts_enabled=site_values().get('news_alerts_enabled', False),
                   tab_themes_enabled=site_values().get('tab_themes_enabled', True),
                   schedule=schedule)


@api.get('/market-data/version')
def market_data_version():
    """Lightweight version and schedule metadata for saved quote/calendar snapshots."""
    shared = shared_public_feed('market-data/version')
    if shared.status_code == 200:
        metadata = shared.get_json()
        if isinstance(metadata, dict) and all(key in metadata for key in ('quotes', 'events', 'server_time')):
            return shared
    if 'shared_news' in current_app.extensions:
        return jsonify(status='unavailable', server_time=now_iso()), 503
    cache = current_app.extensions['market_cache']
    scheduler = current_app.extensions['scheduled_market_data']
    now = now_iso()
    return jsonify(
        server_time=now,
        tab_themes_enabled=site_values().get('tab_themes_enabled', True),
        quotes={'version': cache.inspect('quotes')['updated_at'],
                'schedule': scheduler.public_status('quotes')},
        commodities={'version': cache.inspect('quotes')['updated_at'],
                     'schedule': scheduler.public_status('quotes')},
        events={'version': cache.inspect('events')['updated_at'],
                'schedule': scheduler.public_status('events')},
    )


def restore_news_snapshot(app):
    """Restore the durable archive once without blocking public request threads."""
    try:
        with app.app_context():
            news_service = service('news')
            archive = current_app.extensions['news_history'].query({'region': 'All', 'source': 'all', 'limit': '100'})
            archived_items = archive.get('items', [])
            source_counts = {feed.id: sum(item['source_id'] == feed.id for item in archived_items)
                             for feed in news_service.feeds}
            source_latest = {}
            for item in archived_items:
                stamp = item.get('published_at') or item.get('collected_at') or ''
                source_latest[item['source_id']] = max(source_latest.get(item['source_id']) or '', stamp)
            archive_sources = [{
                'id': feed.id, 'name': feed.name,
                'status': 'ok' if source_counts[feed.id] else ('disabled' if not feed.enabled else 'unavailable'),
                'count': source_counts[feed.id], 'checked_at': archive.get('checked_at')
            } for feed in news_service.feeds]
            collected = max((item.get('collected_at') or '' for item in archived_items), default=None)
            restored = {
                'items': archived_items, 'sources': archive_sources, 'updated_at': collected,
                'last_attempt_at': archive.get('checked_at'), 'status': 'degraded' if archived_items else 'unavailable',
                'refreshing': False, 'archive_fallback': True
            }
            # Rehydrate a cold process from the durable seven-day database archive.
            if current_app.extensions['market_cache'].get(news_service.key, allow_stale=True) is None:
                current_app.extensions['market_cache'].set(news_service.key, restored, news_service.ttl)
    except Exception:
        app.logger.warning('Saved news restore unavailable; will retry')
    finally:
        app.extensions['news_restore']['retry_after'] = monotonic() + 15
        app.extensions['news_restore']['lock'].release()


@api.get('/news')
def news():
    regions = {r.lower(): r for r in (*REGIONS, 'All')}
    raw_region = request.args.get('region', 'All').strip()
    region = regions.get(raw_region.lower()) if raw_region else 'All'
    if not region:
        raise BadRequest('region must be All, US, Europe, Asia, India, or Macro')
    sector = request.args.get('sector', 'All').strip() or 'All'
    sectors = {name.casefold(): name for name in ('All', *SECTORS)}
    sector = sectors.get(sector.casefold())
    if sector is None:
        raise BadRequest('Unknown news sector')
    query = request.args.get('q', '').strip()
    if len(query) > 120:
        raise BadRequest('q must be at most 120 characters')
    try:
        limit = int(request.args.get('limit', '60'))
    except ValueError:
        raise BadRequest('limit must be an integer from 1 to 200') from None
    if not 1 <= limit <= 200:
        raise BadRequest('limit must be an integer from 1 to 200')
    try:
        offset = int(request.args.get('offset', '0'))
    except ValueError:
        raise BadRequest('offset must be a non-negative integer') from None
    if offset < 0:
        raise BadRequest('offset must be a non-negative integer')
    source = request.args.get('source', 'all').strip().lower() or 'all'
    if source != 'all' and source not in {feed.id for feed in service('news').feeds}:
        raise BadRequest('Unknown news source')
    locate = request.args.get('locate', '')
    if locate and not re.fullmatch(r'[A-Za-z0-9_-]{1,80}', locate):
        raise BadRequest('Invalid story ID')
    sync_shared_news(wait=1.5 if request.args.get('initial') == '1' else 0)
    news_service = service('news')
    # Public requests only read saved headlines. Feed fetching is owned by the
    # authenticated background scheduler, never by a visitor's Refresh button.
    if current_app.extensions['market_cache'].get(news_service.key, allow_stale=True) is None:
        app = current_app._get_current_object()
        restore = app.extensions['news_restore']
        if monotonic() >= restore['retry_after'] and restore['lock'].acquire(blocking=False):
            try:
                Thread(target=restore_news_snapshot, args=(app,), daemon=True,
                       name='restore-news-archive').start()
            except Exception:
                restore['lock'].release()
                raise
        return jsonify(status='pending', refreshing=True, retry_after_seconds=2,
                       note='Loading saved headlines…')
    result = news_service.filtered(region, query, limit, progressive=False, source=source, stored_only=True,
                                   sector=sector, offset=offset, locate=locate)
    result['news_alerts_enabled'] = site_values().get('news_alerts_enabled', False)
    result['photos_enabled'] = site_values().get('rss_images_enabled', True)
    if not result['photos_enabled']:
        result['items'] = [{**item, 'image_url': None} for item in result['items']]
    return jsonify(result), 503 if result['status'] == 'unavailable' else 200


@api.get('/news/history')
def news_history():
    allowed=('source','region','q','from','to','limit','offset','as_of','story')
    params={key:request.args[key] for key in allowed if key in request.args}
    if 'story' in params and not re.fullmatch(r'[A-Za-z0-9_-]{1,80}', params['story']):
        raise BadRequest('Invalid story ID')
    if any(len(value)>150 for value in params.values()):raise BadRequest('Archive filter is too long')
    return jsonify(current_app.extensions['news_history'].query(params))


@api.get('/news/<article_id>/summary')
def article_summary(article_id):
    if not re.fullmatch(r'[0-9a-f]{20}', article_id):
        return jsonify(error={'message': 'Article not found'}), 404
    cache = current_app.extensions['market_cache']
    weekly_only = request.args.get('section') == 'weekly'
    if weekly_only and tab_locked('weekly'):
        return locked_tab_response()
    if weekly_only and cache.get('weekly', allow_stale=True) is None:
        # A weekly card may come from browser storage or a different Render process.
        # Coalesce cold lookups. A missing ID must never trigger a publisher crawl.
        lock = current_app.extensions['weekly_lookup_lock']
        if not lock.acquire(blocking=False):
            return jsonify(status='pending'), 202
        try:
            if cache.get('weekly', allow_stale=True) is None and not cache.get('weekly-lookup-attempted'):
                cache.set('weekly-lookup-attempted', True, 30)
                shared = shared_public_feed('weekly')
                if shared.status_code == 423:
                    return shared
                payload = shared.get_json() if shared.status_code == 200 else None
                if isinstance(payload, dict) and payload.get('status') in ('ok', 'degraded') and isinstance(payload.get('items'), list):
                    weekly_service = service('weekly')
                    cache.set(weekly_service.key, payload, weekly_service.ttl)
        finally:
            lock.release()
    item = None
    for key in (('weekly',) if weekly_only else ('news', 'weekly')):
        if tab_locked(key):
            continue
        payload = cache.get(key, allow_stale=True) or {}
        item = next((x for x in payload.get('items', []) if x['id'] == article_id), None)
        if item:
            break
    if item is None:
        return jsonify(error={'message': 'Article not found; refresh the headlines'}), 404
    result = service('article_summaries').request(item)
    code = 202 if result['status'] == 'pending' else 429 if result['status'] == 'busy' else 200
    return jsonify(result), code


@api.get('/events')
def events():
    return shared_snapshot_or_local('events', 'events')



@api.get('/summary')
def summary():
    if not current_app.config['GEMINI_ENABLED']:
        return jsonify(status='disabled', text=None)
    result = current_app.extensions['background_reads'].snapshot('summary')
    return jsonify(result), 503 if result['status'] == 'unavailable' else 200


@api.get('/weekly')
def weekly():
    return shared_snapshot_or_local('weekly', 'items')



def shared_snapshot_or_local(name, item_key, params=None):
    response = shared_public_feed(name, params) if params else shared_public_feed(name)
    if response.status_code == 423:
        return response
    if response.status_code == 200:
        payload = response.get_json()
        if isinstance(payload, dict) and payload.get('status') in ('ok', 'degraded'):
            has_items = isinstance(payload.get(item_key), list) and bool(payload[item_key])
            if name == 'weekly':
                markets = payload.get('markets') or []
                has_prices = any(isinstance(row, dict) and row.get('end_close') is not None for row in markets)
                if has_items or has_prices:
                    weekly_service = service('weekly')
                    weekly_service.cache.set(weekly_service.key, payload, weekly_service.ttl)
                    return response
            elif has_items:
                return response
    if 'shared_news' in current_app.extensions:
        # An empty, successfully checked calendar is valid. Visitors never
        # start a second provider lookup while the scheduled collector is down.
        if response.status_code == 200 and isinstance(payload, dict) and isinstance(payload.get(item_key), list):
            return response
        missing = jsonify(status='unavailable', error={'message':'Saved data temporarily unavailable'})
        missing.status_code = 503
        return missing
    result = current_app.extensions['background_reads'].snapshot(name)
    response = jsonify(result)
    response.status_code = 503 if result['status'] == 'unavailable' else 200
    return response


def shared_public_feed(path, params=None):
    """Read only the public Worker snapshot. Keep visitor credentials on Render."""
    url = 'https://news69-worker.kommasvjc.workers.dev/api/' + path
    if params:
        url += '?' + urlencode(params)
    upstream = Request(url, headers={'Accept': 'application/json', 'User-Agent': 'News69-Kumar2/1.0'})
    try:
        with urlopen(upstream, timeout=8) as response:
            payload = current_app.json.load(response)
        return jsonify(payload)
    except HTTPError as exc:
        code = exc.code
    except (URLError, OSError, ValueError):
        code = 503
    response = jsonify(error={'message': 'Shared feed temporarily unavailable'})
    response.status_code = code
    return response


@api.get('/schedule')
def public_schedule():
    response = shared_public_feed('schedule')
    if response.status_code == 200:
        payload = response.get_json()
        news_schedule = payload.get('datasets', {}).get('news', {})
        sync_shared_news(scheduled_version=news_schedule.get('last_success_at') or '')
        news_schedule['snapshot_version'] = current_app.extensions['market_cache'].inspect('news')['updated_at']
        return jsonify(payload)
    return response


def sync_shared_news(*, wait=0, scheduled_version=''):
    shared_news = current_app.extensions.get('shared_news')
    if shared_news is not None:
        shared_news.sync(wait=wait, scheduled_version=scheduled_version)


@api.get('/site')
def public_site():
    values = site_values()
    fields = ('name', 'contact', 'email', 'telegram_url', 'tab_labels', 'tab_access')
    return jsonify(settings={key: values[key] for key in fields if key in values})


@api.get('/telegram/version')
def telegram_version():
    return shared_public_feed('telegram/version')


@api.post('/telegram/refresh')
def telegram_refresh():
    from dashboard_pages import ORIGIN
    if request.headers.get('Origin') != ORIGIN or request.headers.get('X-News69-Refresh') != '1':
        return jsonify(error={'message': 'Origin rejected'}), 403

    token = current_app.config.get('NEWS69_ADMIN_BRIDGE_SECRET', '')
    if len(token) < 32:
        return jsonify(error={'message': 'Telegram import is temporarily unavailable.'}), 503
    upstream = Request('https://news69-worker.kommasvjc.workers.dev/api/telegram/refresh',
                       method='POST', data=b'', headers={'Accept': 'application/json',
                                                        'User-Agent': 'News69-Kumar2/1.0',
                                                        'Authorization': 'Bearer ' + token})
    try:
        with build_opener(NoRedirect()).open(upstream, timeout=22) as response:
            payload = current_app.json.load(response)
        return jsonify(payload), 200, {'Cache-Control': 'no-store'}
    except HTTPError as error:
        if error.code == 423:
            return locked_tab_response()
        current_app.logger.warning('X import Worker returned HTTP %s', error.code)
    except (URLError, OSError, ValueError) as error:
        current_app.logger.warning('X import Worker request failed: %s', type(error).__name__)
    return jsonify(error={'message': 'Could not import posts right now. Try again shortly.'}), 503


@api.get('/telegram')
def telegram():
    params = {}
    if 'page' in request.args:
        page = request.args.get('page', type=int)
        if page is None or page < 1:
            raise BadRequest('Invalid page')
        params['page'] = page
    return shared_public_feed('telegram', params)


@api.get('/health')
def health():
    cache = current_app.extensions['market_cache']
    states = {name: service(name).health() for name in ('quotes', 'news', 'events', 'weekly')}
    for name, row in states.items():
        timestamp = row.get('updated_at')
        try:
            age = int(datetime.now().timestamp() - datetime.fromisoformat(timestamp).timestamp())
        except (TypeError, ValueError, OverflowError, OSError):
            age = None
        row['age_seconds'] = age
        row['fresh'] = age is not None and 0 <= age <= service(name).ttl
        if row['status'] == 'ok' and not row['fresh']:
            row['status'] = 'stale'
    if 'shared_news' in current_app.extensions:
        shared = shared_public_feed('health')
        data = shared.get_json() if shared.status_code == 200 else None
        if isinstance(data, dict) and isinstance(data.get('providers'), dict) and 'commodities' in data['providers']:
            return jsonify({**data, 'local_news':states['news'], 'service':'up',
                            'status':'ok' if data.get('status') == 'ok' and states['news']['status'] == 'ok' else 'degraded'})
        return jsonify(status='degraded', service='up', timestamp=now_iso(), shared_data='unknown',
                       display_timezone='Asia/Kolkata', local_news=states['news'])
    unhealthy = any(s['status'] != 'ok' for s in states.values())
    return jsonify(status='degraded' if unhealthy else 'ok', service='up', phase=7, timestamp=now_iso(),
                   display_timezone='Asia/Kolkata', providers=states,
                   background= current_app.extensions['background_reads'].status(),
                   cache={'backend': 'memory', 'scope': 'process',
                          **{name: cache.inspect(name) for name in states}})


def create_app(test_config: Mapping | None = None) -> Flask:
    app = Flask(__name__)
    app.config.from_mapping(load_config(read_dotenv=test_config is None))
    if test_config is not None:
        app.config.from_mapping(test_config)
    logging.basicConfig(level=app.config['LOG_LEVEL'],
                        format='%(asctime)s %(levelname)s %(name)s: %(message)s')
    app.logger.setLevel(app.config['LOG_LEVEL'])
    logging.getLogger('yfinance').setLevel(logging.CRITICAL)
    cache = MemoryTTLCache(app.config['CACHE_MAX_ENTRIES'])
    app.extensions['market_cache'] = cache
    app.extensions['weekly_lookup_lock'] = Lock()
    app.extensions['news_restore'] = {'lock': Lock(), 'retry_after': 0}
    timeout = app.config['EXTERNAL_TIMEOUT_SECONDS']
    yahoo = YFinanceProvider(timeout)
    fyers = FyersProvider(app.config['FYERS_CLIENT_ID'], app.config['FYERS_ACCESS_TOKEN'], timeout) if app.config['QUOTE_PROVIDER'] == 'fyers' else None
    news_service = NewsService(cache, app.config['NEWS_CACHE_TTL'], timeout)
    if app.config['NEWS69_SHARED_NEWS']:
        app.extensions['shared_news'] = SharedNews(news_service, app.logger)
    history_service = NewsHistoryService(app.config)
    news_service.archive = history_service
    app.extensions['news_history'] = history_service
    app.extensions['market_services'] = {
        'quotes': QuotesService(cache, yahoo, app.config['QUOTES_CACHE_TTL'], fyers),
        'news': news_service,
        'events': EventsService(cache, yahoo, app.config['EVENTS_CACHE_TTL'], timeout, app.config['EARNINGS_SYMBOLS']),
        'summary': SummaryService(cache, news_service, app.config),
        'weekly': WeeklyService(cache, yahoo, timeout),
        'telegram': TelegramService(cache, timeout, app.config['NEWS69_BOT_ORIGIN']),
        'article_summaries': ArticleSummaryService(timeout, ai=ArticleAI(app.config)),
    }
    from services.background import BackgroundReads
    app.extensions['background_reads'] = BackgroundReads(app.extensions['market_services'])
    app.register_blueprint(web)
    app.register_blueprint(api)
    from seo import seo
    app.register_blueprint(seo)
    app.extensions['site_settings'] = SettingsService(app)
    init_admin(app)
    install_cloudflare_admin(app)
    from services.email_routes import install_email
    install_email(app)
    from services.history_email import install_history_email
    install_history_email(app)
    app.extensions['scheduled_news'] = ScheduledNewsRefresh(app)
    from services.scheduled_news import ScheduledMarketDataRefresh
    app.extensions['scheduled_market_data'] = ScheduledMarketDataRefresh(app)
    app.register_blueprint(tasks)

    request_slots = BoundedSemaphore(8)

    @app.before_request
    def redirect_public_alias():
        if request.method not in ('GET', 'HEAD') or request.host.split(':', 1)[0].lower() != 'news69-kumar2.onrender.com':
            return None
        if request.path.startswith(('/api/', '/admin/api/', '/admin/poch/')):
            return None
        from dashboard_pages import ORIGIN
        return redirect(ORIGIN + request.full_path.removesuffix('?'), code=308)

    @app.before_request
    def admit_request():
        # Leave WSGI threads available for health checks, static assets and login.
        if request.path.startswith('/api/') and request.path != '/api/health':
            if not request_slots.acquire(blocking=False):
                return jsonify(error={'message': 'Server busy; retry shortly'}), 429, {'Retry-After': '3'}
            g.market_slot = True

    @app.teardown_request
    def release_request(error=None):
        if g.pop('market_slot', False):
            request_slots.release()

    @app.before_request
    def settings_sync():
        if request.path.startswith('/admin'):
            request.max_content_length = 150000
        elif request.endpoint not in ('static',):
            app.extensions['site_settings'].current()

    @app.before_request
    def enforce_public_tab_access():
        endpoint = request.endpoint
        locked = {
            'api.news': 'news', 'api.news_version': 'news',
            'api.news_history': 'news', 'api.summary': 'news',
            'api.events': 'horizon', 'api.weekly': 'weekly',
            'api.telegram': 'telegram', 'api.telegram_version': 'telegram',
            'api.telegram_refresh': 'telegram',
        }.get(endpoint)
        if locked and tab_locked(locked):
            return locked_tab_response()
        if endpoint == 'api.article_summary' and tab_locked('news') and tab_locked('weekly'):
            return locked_tab_response()
        return None

    @app.context_processor
    def settings_context():
        return {
            'site': site_values(),
            'analytics_id': app.config['GOOGLE_ANALYTICS_ID'] if request.endpoint in ('web.index', 'web.legal_page') else '',
            'apk': browser_apk(request.headers.get('User-Agent', ''), current_app.root_path) if request.endpoint == 'web.index' else None,
        }

    @app.after_request
    def response_headers(response):
        response.headers['X-Content-Type-Options'] = 'nosniff'
        response.headers['Referrer-Policy'] = 'strict-origin-when-cross-origin'
        response.headers['Content-Security-Policy'] = (
            "default-src 'self'; script-src 'self'; style-src 'self'; "
            "img-src 'self' data: https:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
        # Google access is scoped to public pages and the required tracking hosts.
        if app.config['GOOGLE_ANALYTICS_ID'] and request.endpoint in ('web.index', 'web.legal_page'):
            policy = response.headers['Content-Security-Policy']
            policy = policy.replace("script-src 'self'", "script-src 'self' https://www.googletagmanager.com")
            policy = policy.replace("connect-src 'self'", "connect-src 'self' https://www.google-analytics.com https://region1.google-analytics.com https://analytics.google.com")
            response.headers['Content-Security-Policy'] = policy
        if request.endpoint == 'web.index' and g.get('dashboard_nonce'):
            nonce = "'nonce-" + g.dashboard_nonce + "'"
            policy = response.headers['Content-Security-Policy']
            policy = policy.replace("script-src 'self'", "script-src 'self' " + nonce)
            policy = policy.replace("style-src 'self'", "style-src 'self' " + nonce + "; style-src-attr 'unsafe-inline'")
            response.headers['Content-Security-Policy'] = policy
        if request.endpoint in ('web.index', 'web.download_android_apk'):
            response.vary.add('User-Agent')
            response.headers['Cache-Control'] = 'no-store'
        # Reopening the dashboard must fetch the current deployed HTML.
        if response.is_json or request.path.startswith('/admin') or request.endpoint in ('web.index', 'web.legal_page'):
            response.headers['Cache-Control'] = 'no-store'
        if request.path.startswith('/email/') or request.path.startswith('/api/email/'):
            response.headers['Cache-Control'] = 'no-store'
            response.headers['Referrer-Policy'] = 'no-referrer'
            response.headers['X-Robots-Tag'] = 'noindex, nofollow'
        if request.endpoint == 'email_digest.owner_preview':
            response.headers['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'"
        return optimize_response(response)

    @app.errorhandler(HTTPException)
    def http_error(error):
        response = error.get_response()
        show_detail = isinstance(error, BadRequest) or request.path.startswith('/admin') or request.endpoint == 'history_email.public_code'
        message = error.description if show_detail else error.name
        response.data = app.json.dumps({'error': {'code': error.code, 'message': message}})
        response.content_type = 'application/json'
        return response

    @app.errorhandler(Exception)
    def unexpected_error(error):
        app.logger.exception('Unhandled request error')
        return jsonify(error={'code': 500, 'message': 'Internal server error'}), 500

    app.logger.info('Dashboard ready; providers load on demand')
    return app


if __name__ == '__main__':
    application = create_app()
    application.run(host=application.config['HOST'], port=application.config['PORT'], debug=False)







