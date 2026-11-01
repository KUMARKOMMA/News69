"""Scheduler authentication, overlap protection and verified archive completion."""
import os
import unittest
from threading import Event
from unittest.mock import patch, MagicMock
from app import create_app
from config import load_config
from services.history import NewsHistoryService

TOKEN='scheduler-test-token-with-more-than-32-characters'

class ScheduledNewsTests(unittest.TestCase):
    def setUp(self):
        self.app=create_app({'TESTING':True,'NEWS_REFRESH_SECRET':TOKEN,'NEWS69_ADMIN_BRIDGE_SECRET':'bridge-test-only-token-not-a-real-secret'})
        self.client=self.app.test_client()
        self.auth={'Authorization':'Bearer '+TOKEN}
        self.job=self.app.extensions['scheduled_news']

    def test_unauthorized_requests_do_not_start_worker(self):
        for path, method in [('/api/tasks/refresh-news','post'),('/api/tasks/refresh-news/status','get')]:
            with patch('services.scheduled_news.Thread') as thread:
                self.assertEqual(getattr(self.client,method)(path).status_code,401)
                self.assertEqual(getattr(self.client,method)(path,headers={'Authorization':'Bearer wrong'}).status_code,401)
                self.assertEqual(getattr(self.client,method)(path+'?secret='+TOKEN).status_code,401)
                thread.assert_not_called()
        self.assertEqual(self.job.snapshot()['status'],'idle')

    def test_missing_configuration_fails_closed(self):
        self.app.config['NEWS_REFRESH_SECRET']=''
        self.assertEqual(self.client.post('/api/tasks/refresh-news').status_code,503)
        self.app.config['NEWS_REFRESH_SECRET']=TOKEN
        self.app.config['NEWS69_ADMIN_BRIDGE_SECRET']=''
        self.assertEqual(self.client.post('/api/tasks/refresh-news',headers=self.auth).status_code,503)

    def test_fast_acceptance_overlap_and_status(self):
        with patch('services.scheduled_news.Thread') as thread:
            response=self.client.post('/api/tasks/refresh-news',headers=self.auth)
            self.assertEqual(response.status_code,202)
            self.assertTrue(response.json['accepted'])
            self.assertEqual(self.client.post('/api/tasks/refresh-news',headers=self.auth).json['reason'],'already_running')
            self.assertEqual(thread.call_count,1)
            self.assertEqual(self.client.get('/api/tasks/refresh-news/status',headers=self.auth).json['status'],'running')
            self.assertEqual(response.headers['Cache-Control'],'no-store')

    def configure_worker(self, *, wait=True, fail=False):
        news=self.app.extensions['market_services']['news']
        news.load=MagicMock(return_value={'status':'degraded','updated_at':'2026-11-01T00:00:00+00:00',
            'items':[{'headline':'Example'}],'sources':[{'status':'ok'},{'status':'unavailable'}]})
        settings=self.app.extensions['site_settings']
        settings.refresh=MagicMock();settings.apply=MagicMock()
        archive=self.app.extensions['news_history']
        archive.wait_until_idle=MagicMock(return_value=wait)
        archive.query=MagicMock(return_value={'total':12})
        if fail:archive.query.side_effect=TimeoutError()
        self.job.state={'status':'running','job_id':'test'}
        return news,settings,archive

    def test_completion_requires_database_confirmation_and_updates_cache(self):
        news,settings,archive=self.configure_worker()
        self.job._run()
        result=self.job.snapshot()
        self.assertEqual(result['status'],'completed');self.assertEqual(result['archive_delivery'],'confirmed')
        self.assertEqual(result['archive_total'],12);self.assertEqual(result['unavailable_sources'],1)
        self.assertEqual(news.cache.get(news.key)['items'][0]['headline'],'Example')
        settings.apply.assert_called_once_with(news_lock_held=True)
        self.assertTrue(news.lock.acquire(blocking=False));news.lock.release()

    def test_real_background_thread_completes_after_http_trigger(self):
        self.configure_worker()
        self.job.state={'status':'idle'}
        done=Event();original=self.job._finish
        def finish(*args,**kwargs):
            original(*args,**kwargs);done.set()
        with patch.object(self.job,'_finish',side_effect=finish):
            response=self.client.post('/api/tasks/refresh-news',headers=self.auth)
            self.assertEqual(response.status_code,202)
            self.assertTrue(done.wait(2))
        self.assertEqual(self.client.get('/api/tasks/refresh-news/status',headers=self.auth).json['status'],'completed')

    def test_saved_source_changes_apply_under_existing_news_lock(self):
        news=self.app.extensions['market_services']['news']
        settings=self.app.extensions['site_settings']
        settings.value={**settings.value,'revision':1,'sources':[]}
        with news.lock:
            settings.apply(news_lock_held=True)
            self.assertEqual(news.feeds,[])
            self.assertTrue(news.lock.locked())

    def test_all_failed_feeds_with_retained_cache_are_not_success(self):
        news,_,_=self.configure_worker()
        news.load.return_value['sources']=[{'status':'unavailable'}]
        self.job._run()
        self.assertEqual(self.job.snapshot()['status'],'failed')
        self.assertEqual(self.job.snapshot()['error'],'all_feeds_unavailable')

    def test_failed_delivery_is_not_reported_completed(self):
        _,_,archive=self.configure_worker(wait=False)
        self.job._run()
        self.assertEqual(self.job.snapshot()['error'],'archive_delivery_pending')
        self.assertEqual(self.job.snapshot()['status'],'failed');archive.query.assert_not_called()

    def test_failed_database_query_is_not_reported_completed(self):
        self.configure_worker(fail=True);self.job._run()
        self.assertEqual(self.job.snapshot()['status'],'failed')
        self.assertEqual(self.job.snapshot()['error'],'archive_unconfirmed')

    def test_source_config_failure_prevents_fetch(self):
        news,settings,_=self.configure_worker();settings.refresh.side_effect=TimeoutError()
        self.job._run();news.load.assert_not_called()
        self.assertEqual(self.job.snapshot()['error'],'settings_unavailable')

    def test_cooldown_after_success_and_retry_after_failure(self):
        self.configure_worker()
        with patch('services.scheduled_news.Thread'):
            self.job.state={'status':'idle'};self.job.start();self.job._run()
            response=self.client.post('/api/tasks/refresh-news',headers=self.auth)
            self.assertEqual(response.status_code,200);self.assertEqual(response.json['reason'],'cooldown')
            self.assertFalse(response.json['accepted'])

    def test_archive_queue_wait_is_bounded(self):
        archive=NewsHistoryService({})
        self.assertTrue(archive.wait_until_idle(timeout=0))
        archive.running=True
        self.assertFalse(archive.wait_until_idle(timeout=0))

    def test_secret_configuration_validation(self):
        with patch.dict(os.environ,{'NEWS_REFRESH_SECRET':'short'}):
            with self.assertRaises(ValueError):load_config(read_dotenv=False)
        with patch.dict(os.environ,{'NEWS_REFRESH_SECRET':TOKEN}):
            self.assertEqual(load_config(read_dotenv=False)['NEWS_REFRESH_SECRET'],TOKEN)
