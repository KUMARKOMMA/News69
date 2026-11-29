"""Nonblocking configuration sync with the bot's existing persistent database."""
from dataclasses import asdict
import json
import logging
from threading import Lock, Thread
from time import monotonic
from feeds import Feed, get_feeds
from services.http import fetch
from werkzeug.exceptions import ServiceUnavailable, BadRequest, Conflict, Unauthorized

log=logging.getLogger(__name__)
BOT_ORIGIN='https://telegram-bot-multi-user.onrender.com'
# A sleeping Render Free bot can take about a minute to wake; other external calls stay capped at 8 seconds.
ADMIN_BRIDGE_TIMEOUT=75
# External photos wait for the persisted preference on a cold start.
DEFAULT_SETTINGS={'name':'News 69','contact':'Kumar','email':'kommasvjc@gmail.com','telegram_url':'https://t.me/pikinava','theme':'dark','tab_themes_enabled':True,
 'news_seconds':300,'quotes_seconds':60,'telegram_seconds':10,'new_badge_seconds':5,
 'tab_labels':{'news':'Latest news','markets':'Markets & indices','assets':'COMMODITIES','horizon':'EVENTS','weekly':'Last Week','telegram':'Telegram','contact':'Contact Us'},'saved_news':True,'ai_summary':True,'rss_images_enabled':False,'news_alerts_enabled':False,
 'notice':'Not investment advice. Market information is for education and general information only. Verify sources before making financial decisions.'}


def default_sources():
    return [{**asdict(f),'tab':True} for f in get_feeds()]


def bridge(config,path,*,method='GET',payload=None):
    token = config.get('NEWS69_D1_SETTINGS_TOKEN', '')
    use_worker = path == 'state' and bool(token)
    secret = token if use_worker else config.get('NEWS69_ADMIN_BRIDGE_SECRET', '')
    if len(secret)<32:raise ServiceUnavailable('Owner administration is not configured')
    kwargs={'headers':{'Authorization':'Bearer '+secret}}
    if payload is not None:kwargs['json']=payload
    if use_worker:
        url = 'https://news69-worker.kommasvjc.workers.dev/admin/api/state'
        kwargs['allow_redirects'] = False
    else:
        url = config.get('NEWS69_BOT_ORIGIN', BOT_ORIGIN) + '/bridge/news69/' + path
    try:
        value = json.loads(fetch(url, method=method, timeout=ADMIN_BRIDGE_TIMEOUT,
                                 max_timeout=ADMIN_BRIDGE_TIMEOUT, **kwargs))
        if use_worker:
            value.pop('ai_available', None)
            value.pop('csrf', None)
        return value
    except Exception as error:
        response=getattr(error,'response',None)
        status=getattr(response,'status_code',None)
        if status in (400,401,404,409):
            try:detail=json.loads(response.content).get('detail','Request rejected')
            except Exception:detail='Request rejected'
            if status==409:raise Conflict(detail) from None
            if status==401:raise Unauthorized('Owner login expired or invalid') from None
            raise BadRequest(detail) from None
        log.warning('Admin storage request failed (%s)',type(error).__name__)
        raise ServiceUnavailable('Admin storage is temporarily unavailable. Please retry; your changes were not confirmed.') from None


class SettingsService:
    def __init__(self,app):
        self.app=app;self.lock=Lock();self.next_check=0
        self.value={'revision':0,'sources':None,'settings':dict(DEFAULT_SETTINGS),'policies':{},'audit':[]}
        self.feed_revision=None
    def refresh(self):
        value=bridge(self.app.config,'state')
        if not isinstance(value,dict) or type(value.get('revision')) is not int:raise ValueError('Invalid saved configuration')
        if value['revision']>=self.value['revision']:self.value=value
        return value
    def current(self):
        if not self.app.testing and self.app.config.get('NEWS69_ADMIN_BRIDGE_SECRET') and monotonic()>=self.next_check and self.lock.acquire(blocking=False):
            self.next_check=monotonic()+30
            def worker():
                try:self.refresh()
                except Exception:log.warning('Settings sync unavailable; keeping current configuration')
                finally:self.lock.release()
            Thread(target=worker,name='settings-sync',daemon=True).start()
        self.apply()
        return self.value
    def accept(self,value):
        self.value=value;self.next_check=monotonic()+30;self.apply()
    def apply(self, *, news_lock_held=False):
        services=self.app.extensions.get('market_services',{})
        value=self.value
        settings={**DEFAULT_SETTINGS,**value.get('settings',{})}
        if services:
            services['quotes'].ttl=settings['quotes_seconds']
            services['telegram'].ttl=settings['telegram_seconds']
            services['article_summaries'].ai.enabled=settings['ai_summary'] and bool(self.app.config.get('GEMINI_API_KEY'))
            news=services['news'];news.ttl=settings['news_seconds']
            if value['sources'] is not None and self.feed_revision!=value['revision']:
                trusted={f.id:(f.url,f.fallback_url) for f in get_feeds()}
                feeds=[Feed(id=f['id'],name=f['name'],url=f['url'],region=f['region'],enabled=f['enabled'],
                       publisher_domain=f.get('publisher_domain',''),via_google=f.get('via_google',False),
                       fallback_url=f.get('fallback_url',''),tab=f.get('tab',True),managed=trusted.get(f['id'])!=(f['url'],f.get('fallback_url',''))) for f in value['sources']]
                if news_lock_held or news.lock.acquire(blocking=False):
                    try:
                        if news.feeds!=feeds:
                            news.feeds=feeds;news.cache.delete(news.key)
                        self.feed_revision=value['revision']
                    finally:
                        if not news_lock_held:news.lock.release()




