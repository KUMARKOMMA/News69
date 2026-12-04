import unittest
from threading import Lock
from types import SimpleNamespace
from unittest.mock import Mock, patch

from serve import warm_news
from services.cache import MemoryTTLCache
from services.scheduled_news import ScheduledMarketDataRefresh


class CollectionSafetyTests(unittest.TestCase):
    def test_no_rss_calls_on_a_shared_news_cold_start(self):
        news = Mock()
        app = SimpleNamespace(extensions={'shared_news': object(), 'market_services': {'news': news}})
        warm_news(app)
        news.fast_snapshot.assert_not_called()

    def test_managed_local_collection_applies_saved_settings_before_fetch(self):
        news = Mock()
        news.lock = Lock()
        settings = Mock()
        settings.value = {'settings': {}}
        app = SimpleNamespace(extensions={'site_settings': settings, 'market_services': {'news': news}},
                              config={'NEWS69_ADMIN_BRIDGE_SECRET': 'fixture'}, logger=Mock())
        order = []
        settings.refresh.side_effect = lambda: order.append('settings')
        settings.apply.side_effect = lambda news_lock_held: order.append('apply')
        news.fast_snapshot.side_effect = lambda: order.append('collect')
        with patch('serve.Thread', side_effect=lambda target, **kwargs: SimpleNamespace(start=target)):
            warm_news(app)
            self.assertEqual(order, ['settings', 'apply', 'collect'])
            settings.value = {'settings': {'tab_access': {'tabs': {'news': False}}}}
            warm_news(app)
            self.assertEqual(order[-2:], ['settings', 'apply'])
            settings.refresh.side_effect = TimeoutError()
            warm_news(app)
            news.fast_snapshot.assert_called_once()

    def test_unavailable_market_jobs_never_record_a_success(self):
        cache = MemoryTTLCache()
        service = SimpleNamespace(cache=cache, key='quotes', ttl=300, lock=Lock(),
                                  load=lambda old: {'status': 'unavailable', 'updated_at': 'attempt-time'})
        jobs = ScheduledMarketDataRefresh(SimpleNamespace(extensions={'market_services': {'quotes': service}}))
        jobs._run('quotes')
        self.assertEqual(jobs.snapshot('quotes')['status'], 'failed')
        self.assertIsNone(jobs.public_status('quotes')['last_success_at'])
        self.assertNotIn('cron_completed_at', cache.get('quotes'))
        cached = {'status': 'ok', 'updated_at': 'previous-success'}
        cache.set('quotes', cached, 300)
        jobs._run('quotes')
        self.assertEqual(jobs.snapshot('quotes')['error'], 'provider_unavailable')
        self.assertEqual(cache.get('quotes'), cached)
        self.assertEqual(jobs.public_status('quotes')['last_success_at'], 'previous-success')
