"""Read the public channel feed captured by the existing bot; no Telegram credentials."""
import logging
import json
from time import monotonic
from datetime import datetime, timezone
from bs4 import BeautifulSoup
from services.common import CachedService, now_iso, recent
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
    def __init__(self, cache, timeout=8):
        super().__init__(cache, 'telegram', 60)
        self.timeout = timeout
        self.manual_at = None

    def refresh_now(self):
        # Coalesce manual clicks, but bypass the normal 60-second feed TTL.
        with self.lock:
            now = monotonic()
            if self.manual_at is not None and now - self.manual_at < 5:
                cached = self.cache.get(self.key, allow_stale=True)
                if cached is not None:
                    return self._envelope(cached)
            self.manual_at = now
            value = self.load(self.cache.get(self.key, allow_stale=True))
            value['last_attempt_at'] = now_iso()
            self.cache.set(self.key, value, 30 if value['status'] == 'unavailable' else self.ttl)
            return self._envelope(value)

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
            payload = json.loads(fetch('https://telegram-bot-multi-user.onrender.com/public/news69-channel', timeout=self.timeout))
            if payload.get('channel') != CHANNEL or payload.get('status') != 'ok' or not isinstance(payload.get('items'), list):
                raise ValueError('Bot channel feed unavailable')
            items = []
            for post in payload['items'][:50]:
                ident = str(post.get('id', ''))
                if not ident.isdigit():
                    continue
                items.append({'id': ident, 'text': str(post.get('text') or '')[:6000],
                              'url': CHANNEL_URL + '/' + ident, 'published_at': post.get('published_at'),
                              'edited_at': post.get('edited_at'), 'expires_at': post.get('expires_at'), 'has_media': bool(post.get('has_media'))})
            return {'status': 'ok', 'items': items, 'channel': CHANNEL,
                    'channel_url': CHANNEL_URL, 'updated_at': now_iso(), 'paused': bool(payload.get('paused')),
                    'note': 'Incoming Telegram posts are paused by the owner.' if payload.get('paused') else ('' if items else 'Waiting for new channel posts from the connected bot.')}
        except Exception as error:
            log.warning('Telegram bot feed unavailable (%s)', type(error).__name__)
            if old and recent(old.get('updated_at'), 86400):
                return {**old, 'status': 'degraded', 'note': 'Showing cached posts. Telegram is temporarily unavailable.'}
            return {'status': 'unavailable', 'items': [], 'channel': CHANNEL,
                    'channel_url': CHANNEL_URL, 'updated_at': None,
                    'note': 'Posts are temporarily unavailable. Open the channel on Telegram.'}
