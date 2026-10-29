"""Public Telegram parsing, cache fallback and API checks."""
import unittest
from unittest.mock import patch
from services.telegram import parse_posts, TelegramService
from services.cache import MemoryTTLCache
from services.common import now_iso
from app import create_app

class TelegramTests(unittest.TestCase):
    def test_parse_safe_text_order_and_channel(self):
        raw = '''<div class="tgme_widget_message" data-post="news69k/2"><div class="tgme_widget_message_text">Market &amp; news <b>today</b></div><time datetime="2026-10-29T08:00:00+00:00"></time></div><div class="tgme_widget_message" data-post="other/99"></div><div class="tgme_widget_message" data-post="news69k/4"><a class="tgme_widget_message_photo_wrap"></a></div>'''
        posts = parse_posts(raw)
        self.assertEqual([p['id'] for p in posts], ['4', '2'])
        self.assertTrue(posts[0]['has_media'])
        self.assertEqual(posts[1]['text'], 'Market & news\ntoday')
        self.assertNotIn('<b>', posts[1]['text'])

    def test_cache_and_stale(self):
        service = TelegramService(MemoryTTLCache(10))
        with patch('services.telegram.fetch', return_value=b'{"channel":"news69k","status":"ok","items":[]}') as fetch:
            self.assertEqual(service.snapshot()['status'], 'ok')
            service.snapshot()
            self.assertEqual(fetch.call_count, 1)
        with patch('services.telegram.fetch', side_effect=TimeoutError):
            self.assertEqual(service.load({'updated_at':now_iso(),'items':[]})['status'], 'degraded')
            self.assertEqual(service.load(None)['status'], 'unavailable')

    def test_api(self):
        app = create_app({'TESTING':True})
        service = app.extensions['market_services']['telegram']
        with patch.object(service, 'snapshot', return_value={'status':'ok','items':[]}):
            self.assertEqual(app.test_client().get('/api/telegram').status_code, 200)
        page = app.test_client().get('/').get_data(as_text=True)
        self.assertIn('id="tab-telegram"', page)
        self.assertIn('https://t.me/news69k', page)

    def test_cached_expired_posts_are_excluded(self):
        cache=MemoryTTLCache(10)
        service=TelegramService(cache)
        cache.set('telegram',{'status':'ok','items':[{'id':'1','expires_at':'2000-01-01T00:00:00+00:00'},{'id':'2','expires_at':None}]},60)
        self.assertEqual([p['id'] for p in service.snapshot()['items']],['2'])

    def test_manual_refresh_bypasses_ttl_and_coalesces_clicks(self):
        cache=MemoryTTLCache(10);service=TelegramService(cache)
        cache.set('telegram',{'status':'ok','items':[{'id':'1'}]},60)
        new={'status':'ok','items':[{'id':'2'}]}
        with patch.object(service,'load',return_value=new) as load:
            self.assertEqual(service.refresh_now()['items'][0]['id'],'2')
            self.assertEqual(service.refresh_now()['items'][0]['id'],'2')
            self.assertEqual(load.call_count,1)

    def test_refresh_query_uses_manual_path(self):
        app=create_app({'TESTING':True})
        service=app.extensions['market_services']['telegram']
        with patch.object(service,'refresh_now',return_value={'status':'ok','items':[]}) as refresh:
            self.assertEqual(app.test_client().get('/api/telegram?refresh=1').status_code,200)
            refresh.assert_called_once()
