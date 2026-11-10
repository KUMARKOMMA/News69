"""Read the public channel feed captured by the existing bot; no Telegram credentials."""
import logging
import json
import re
from datetime import datetime, timezone
from bs4 import BeautifulSoup
from services.common import CachedService, now_iso
from services.http import fetch

log = logging.getLogger(__name__)
CHANNEL = 'news69k'
CHANNEL_URL = 'https://t.me/' + CHANNEL


def parse_posts(raw):
    soup = BeautifulSoup(raw, 'html.parser')
    posts = {}
    for node in soup.select('.tgme_widget_message[data-post]'):
        identity = node.get('data-post', '')
        channel, _, number = identity.partition('/')
        if channel != CHANNEL or not number.isdigit():
            continue
        text = node.select_one('.tgme_widget_message_text')
        stamp = node.select_one('time[datetime]')
        posts[int(number)] = {
            'id': number, 'text': text.get_text('\n', strip=True)[:6000] if text else '',
            'published_at': stamp.get('datetime') if stamp else None,
            'url': CHANNEL_URL + '/' + number,
            'has_media': bool(node.select_one('.tgme_widget_message_photo_wrap, .tgme_widget_message_video, .tgme_widget_message_document_wrap, .tgme_widget_message_voice_player')),
        }
    return [posts[key] for key in sorted(posts, reverse=True)][:20]


class TelegramService(CachedService):
    def __init__(self, cache, timeout=8, bot_origin='https://telegram-bot-multi-user.onrender.com'):
        self.bot_origin = bot_origin.rstrip('/')
        super().__init__(cache, 'telegram', 10)
        self.timeout = timeout

    def refresh_now(self):
        # One upstream read at a time; never fill all WSGI threads with lock waiters.
        if not self.lock.acquire(blocking=False):
            return self._refreshing()
        try:
            value = self.load(self.cache.get(self.key, allow_stale=True))
            value['last_attempt_at'] = now_iso()
            self.cache.set(self.key, value, self.ttl)
            return self._envelope(value)
        finally:
            self.lock.release()

    def snapshot(self):
        if self.lock.locked():
            return self._refreshing()
        value = self.cache.get(self.key)
        return self._envelope(value) if value is not None else self.refresh_now()

    def _refreshing(self):
        # Unverified copies stay hidden so owner deletions cannot be resurrected.
        return {'status': 'ok', 'refreshing': True, 'items': [], 'channel': CHANNEL,
                'updated_at': None, 'note': 'Posts are being checked. The next automatic refresh will show the result.'}

    def _envelope(self, value):
        result = super()._envelope(value)
        now = datetime.now(timezone.utc)
        def active(post):
            if not post.get('expires_at'):
                return True
            try:
                return datetime.fromisoformat(post['expires_at']) > now
            except (TypeError, ValueError):
                return False
        return {**result, 'items': [post for post in result.get('items', []) if active(post)]}

    def load(self, old):
        try:
            payload = json.loads(fetch(self.bot_origin+'/public/news69-channel', timeout=self.timeout))
            channel = payload.get('channel', '')
            if not isinstance(channel,str) or not re.fullmatch(r'[a-z][a-z0-9_]{4,31}',channel) or payload.get('status') != 'ok' or not isinstance(payload.get('items'), list):
                raise ValueError('Bot channel feed unavailable')
            items = []
            for post in payload['items'][:50]:
                ident = str(post.get('id', ''))
                source = post.get('channel') or (CHANNEL if ':' not in ident else ident.split(':')[0])
                number = str(post.get('message_id') or ident.split(':')[-1])
                if not isinstance(source,str) or not re.fullmatch(r'[a-z][a-z0-9_]{4,31}',source) or not re.fullmatch(r'[1-9][0-9]{0,11}',number):
                    continue
                expected = number if source == CHANNEL else source+':'+number
                if ident != expected:
                    continue
                items.append({'id': ident, 'channel':source, 'message_id':number, 'text': str(post.get('text') or ''),
                              'url': 'https://t.me/' + source + '/' + number, 'published_at': post.get('published_at'),
                              'edited_at': post.get('edited_at'), 'expires_at': post.get('expires_at'), 'has_media': bool(post.get('has_media'))})
            return {'status': 'ok', 'items': items, 'channel': channel,
                    'channel_url': 'https://t.me/'+channel, 'updated_at': now_iso(), 'paused': bool(payload.get('paused')),
                    'note': 'Incoming Telegram posts are paused by the owner.' if payload.get('paused') else ('' if items else 'Waiting for new channel posts from the connected bot.')}
        except Exception as error:
            log.warning('Telegram bot feed unavailable (%s)', type(error).__name__)
            return {'status': 'unavailable', 'items': [], 'channel': CHANNEL,
                    'channel_url': CHANNEL_URL, 'updated_at': None,
                    'note': 'Could not verify the current posts. Cached posts are hidden because they may have been deleted. Please retry.'}



