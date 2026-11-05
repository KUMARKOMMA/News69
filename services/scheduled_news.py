"""Authenticated scheduler jobs reuse RSS services and confirm archive delivery."""
import hmac
import logging
from datetime import datetime, timezone, timedelta
from threading import Lock, Thread
from time import monotonic
from uuid import uuid4
from flask import Blueprint, current_app, jsonify, request
from werkzeug.exceptions import ServiceUnavailable, Unauthorized
from services.common import now_iso

log = logging.getLogger(__name__)
tasks = Blueprint('scheduled_news', __name__, url_prefix='/api/tasks')


def authorized_job():
    secret = current_app.config.get('NEWS_REFRESH_SECRET', '')
    if not secret:
        raise ServiceUnavailable('Scheduled news refresh is not configured')
    supplied = request.headers.get('Authorization', '')
    expected = ('Bearer ' + secret).encode('utf-8')
    if len(supplied) > 300 or not hmac.compare_digest(supplied.encode('utf-8'), expected):
        raise Unauthorized()
    return current_app.extensions['scheduled_news']


@tasks.post('/refresh-news')
def refresh_news():
    job = authorized_job()
    if not current_app.config.get('NEWS69_ADMIN_BRIDGE_SECRET'):
        raise ServiceUnavailable('News archive is not configured')
    payload, code = job.start()
    return jsonify(payload), code


@tasks.get('/refresh-news/status')
def refresh_status():
    return jsonify(authorized_job().snapshot())


class ScheduledNewsRefresh:
    """One job per process, matching the single-process Waitress deployment."""
    def __init__(self, app):
        self.app = app
        self.lock = Lock()
        self.next_run = 0
        self.state = {'status': 'idle', 'job_id': None, 'scope': 'process',
                      'note': 'No scheduler run recorded since this process started.'}

    def snapshot(self):
        with self.lock:
            return {**self.state, 'next_run_after_seconds': max(0, int(self.next_run - monotonic()))}

    def public_status(self):
        """Only public schedule metadata; never expose scheduler credentials."""
        now = datetime.now(timezone.utc)
        next_at = datetime.fromtimestamp((int(now.timestamp()) // 300 + 1) * 300, timezone.utc)
        value = self.app.extensions['market_cache'].get('news', allow_stale=True) or {}
        with self.lock:
            status = self.state['status']
        return {'status': status, 'server_time': now.isoformat(),
                'next_scheduled_at': next_at.isoformat(), 'timezone': 'Asia/Kolkata',
                'last_success_at': value.get('cron_completed_at'), 'interval_seconds': 300}

    def start(self):
        with self.lock:
            if self.state['status'] == 'running':
                return {**self.state, 'accepted': False, 'reason': 'already_running'}, 202
            if monotonic() < self.next_run:
                return {**self.state, 'accepted': False, 'reason': 'cooldown',
                        'next_run_after_seconds': max(1, int(self.next_run - monotonic()))}, 200
            self.state = {'status': 'running', 'job_id': uuid4().hex, 'scope': 'process',
                          'started_at': now_iso(), 'finished_at': None,
                          'archive_delivery': 'pending'}
            self.next_run = monotonic() + 240
            payload = {**self.state, 'accepted': True,
                       'status_url': '/api/tasks/refresh-news/status'}
        try:
            Thread(target=self._run, name='scheduled-news-refresh', daemon=True).start()
        except Exception:
            self._finish('failed', error='worker_start_failed')
            raise ServiceUnavailable('Could not start news refresh') from None
        return payload, 202

    def _finish(self, status, **details):
        with self.lock:
            self.state.update(status=status, finished_at=now_iso(), **details)
            if status == 'failed':
                self.next_run = monotonic() + 60

    def _run(self):
        news = self.app.extensions['market_services']['news']
        archive = self.app.extensions['news_history']
        settings = self.app.extensions['site_settings']
        stage = 'settings_unavailable'
        try:
            # Read saved source toggles before a visitor-free import; never use stale defaults.
            settings.refresh()
            stage = 'feed_refresh_failed'
            if not news.lock.acquire(timeout=60):
                raise TimeoutError('Existing RSS refresh did not finish')
            try:
                settings.apply(news_lock_held=True)
                old = news.cache.get(news.key, allow_stale=True)
                result = news.load(old)
                result.update(refreshing=False, last_attempt_at=now_iso())
            finally:
                news.lock.release()
            counts = {'headline_count': len(result.get('items', [])),
                      'successful_sources': sum(s['status'] == 'ok' for s in result.get('sources', [])),
                      'unavailable_sources': sum(s['status'] == 'unavailable' for s in result.get('sources', [])),
                      'feed_status': result['status'], 'feeds_checked_at': result.get('updated_at')}
            if result['status'] == 'unavailable' or (not counts['successful_sources'] and counts['unavailable_sources']):
                self._finish('failed', error='all_feeds_unavailable', **counts)
                return
            stage = 'archive_unconfirmed'
            if not archive.wait_until_idle(timeout=90):
                self._finish('failed', error='archive_delivery_pending', archive_delivery='pending', **counts)
                return
            # Confirm the database is reachable; an accepted HTTP trigger alone is not success.
            saved = archive.query({'limit': '1'})
            # Publish only once the scheduled refresh and archive delivery succeed.
            result['cron_completed_at'] = now_iso()
            news.cache.set(news.key, result, news.ttl)
            self._finish('completed', archive_delivery='confirmed', archive_total=saved['total'], **counts)
            log.info('Scheduled news refresh completed: %s headlines, %s unavailable sources',
                     counts['headline_count'], counts['unavailable_sources'])
        except Exception as error:
            log.warning('Scheduled news refresh failed at %s (%s)', stage, type(error).__name__)
            self._finish('failed', error=stage)
