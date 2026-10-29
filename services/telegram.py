"""Read recent posts from the configured public Telegram channel; no bot access."""
import logging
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

    def load(self, old):
        try:
            raw = fetch('https://t.me/s/' + CHANNEL, timeout=self.timeout)
            soup = BeautifulSoup(raw, 'html.parser')
            if not soup.select_one('.tgme_channel_info') and not soup.select_one('.tgme_widget_message'):
                raise ValueError('Public channel preview unavailable')
            return {'status': 'ok', 'items': parse_posts(raw), 'channel': CHANNEL,
                    'channel_url': CHANNEL_URL, 'updated_at': now_iso(), 'note': ''}
        except Exception as error:
            log.warning('Telegram public preview unavailable (%s)', type(error).__name__)
            if old and recent(old.get('updated_at'), 86400):
                return {**old, 'status': 'degraded', 'note': 'Showing cached posts. Telegram is temporarily unavailable.'}
            return {'status': 'unavailable', 'items': [], 'channel': CHANNEL,
                    'channel_url': CHANNEL_URL, 'updated_at': None,
                    'note': 'Posts are temporarily unavailable. Open the channel on Telegram.'}
