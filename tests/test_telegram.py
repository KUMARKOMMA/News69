"""Public Telegram parsing, cache fallback and API checks."""
import unittest
from io import BytesIO
from unittest.mock import patch
from services.telegram import parse_posts, TelegramService
from services.cache import MemoryTTLCache
from services.common import now_iso
from app import create_app

class TelegramTests(unittest.TestCase):
    def test_concurrent_refresh_does_not_block_or_repeat_upstream(self):
        import threading
        service=TelegramService(MemoryTTLCache(10));entered=threading.Event();release=threading.Event()
        def fetch_slow(*args,**kwargs):
            entered.set();release.wait(3)
            return b'{"channel":"news69k","status":"ok","items":[]}'
        with patch('services.telegram.fetch',side_effect=fetch_slow) as fetch:
            worker=threading.Thread(target=service.refresh_now);worker.start()
            try:
                self.assertTrue(entered.wait(1))
                for _ in range(20):
                    self.assertTrue(service.refresh_now()['refreshing'])
                    self.assertEqual(service.snapshot()['items'],[])
                self.assertEqual(fetch.call_count,1)
            finally:release.set();worker.join(3)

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
            self.assertEqual(service.load({'updated_at':now_iso(),'items':[{'id':'deleted'}]})['items'], [])
            self.assertEqual(service.load(None)['status'], 'unavailable')

    def test_api(self):
        app = create_app({'TESTING':True})
        service = app.extensions['market_services']['telegram']
        with patch('app.urlopen', return_value=BytesIO(b'{"status":"ok","items":[]}')):
            self.assertEqual(app.test_client().get('/api/telegram').status_code, 200)
        page = app.test_client().get('/').get_data(as_text=True)
        self.assertIn('id="tab-telegram"', page)
        self.assertIn('https://t.me/news69k', page)

    def test_cached_expired_posts_are_excluded(self):
        cache=MemoryTTLCache(10)
        service=TelegramService(cache)
        cache.set('telegram',{'status':'ok','items':[{'id':'1','expires_at':'2000-01-01T00:00:00+00:00'},{'id':'2','expires_at':None}]},60)
        self.assertEqual([p['id'] for p in service.snapshot()['items']],['2'])

    def test_immediate_refresh_after_admin_delete_does_not_reuse_response(self):
        cache = MemoryTTLCache(10)
        service = TelegramService(cache)
        before = b'{"channel":"news69k","status":"ok","items":[{"id":"122","text":"Test"}]}'
        after = b'{"channel":"news69k","status":"ok","items":[]}'
        with patch('services.telegram.fetch', side_effect=[before, after]) as fetch:
            self.assertEqual(service.refresh_now()['items'][0]['id'], '122')
            # Owner deletes immediately after a successful refresh, inside the old 5s window.
            self.assertEqual(service.refresh_now()['items'], [])
            self.assertEqual(service.snapshot()['items'], [])
            self.assertEqual(fetch.call_count, 2)

    def test_failed_refresh_does_not_resurrect_a_deleted_post(self):
        cache = MemoryTTLCache(10)
        service = TelegramService(cache)
        cache.set('telegram', {'status':'ok', 'updated_at':now_iso(), 'items':[{'id':'122'}]}, 60)
        with patch('services.telegram.fetch', side_effect=TimeoutError):
            result = service.refresh_now()
        self.assertEqual(result['status'], 'unavailable')
        self.assertEqual(result['items'], [])
        self.assertEqual(service.snapshot()['items'], [])

    def test_refresh_query_is_read_only_and_post_requires_origin(self):
        from dashboard_pages import ORIGIN
        app = create_app({'TESTING':True, 'NEWS69_ADMIN_BRIDGE_SECRET':'fixture-'*6})
        client = app.test_client()
        with patch('app.urlopen', return_value=BytesIO(b'{"status":"ok","items":[]}')) as read, patch('app.build_opener') as opener:
            self.assertEqual(client.get('/api/telegram?refresh=1').status_code, 200)
            self.assertEqual(read.call_args.args[0].full_url.split('/')[-1], 'telegram')
            self.assertEqual(client.post('/api/telegram/refresh').status_code, 403)
            opener.assert_not_called()
            opener.return_value.open.return_value = BytesIO(b'{"status":"ok","imported":1}')
            response = client.post('/api/telegram/refresh',headers={'Origin':ORIGIN,'X-News69-Refresh':'1'})
            self.assertEqual(response.json['imported'], 1)
            self.assertEqual(opener.return_value.open.call_args.args[0].method, 'POST')
