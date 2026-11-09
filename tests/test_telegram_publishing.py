import importlib.util
import sys
import unittest
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest.mock import Mock, patch
from flask import Flask, request
from werkzeug.exceptions import Unauthorized, Forbidden


class PublishingRoutesTests(unittest.TestCase):
    def setUp(self):
        self.owner=Mock();self.csrf=Mock();self.bridge=Mock(return_value={'config':{'enabled':False}})
        admin=ModuleType('admin');admin.owner=self.owner;admin.csrf=self.csrf;admin.body=lambda:request.get_json()
        settings=ModuleType('services.admin_settings');settings.bridge=self.bridge
        news=ModuleType('services.news');news.plain_text=lambda s,*args:str(s or '')
        modules=patch.dict(sys.modules,{'admin':admin,'services.admin_settings':settings,'services.news':news})
        modules.start();self.addCleanup(modules.stop)
        path=Path(__file__).parents[1]/'services/telegram_publishing.py'
        spec=importlib.util.spec_from_file_location('publishing_routes_test',path)
        self.module=importlib.util.module_from_spec(spec);spec.loader.exec_module(self.module)
        self.app=Flask(__name__);self.app.register_blueprint(self.module.publishing)
        self.app.extensions['market_cache']=SimpleNamespace(get=lambda *a,**kw:{'items':[{'headline':'A headline','url':'https://publisher.example/story','region':'India','source':'Publisher','source_id':'publisher','summary':'Original brief','summary_kind':'publisher_excerpt'}]})
        self.client=self.app.test_client()
    def test_read_and_write_call_existing_owner_and_csrf_guards(self):
        self.owner.side_effect=Unauthorized()
        self.assertEqual(self.client.get('/admin/api/publishing').status_code,401)
        self.bridge.assert_not_called()
        self.csrf.side_effect=Forbidden()
        self.assertEqual(self.client.post('/admin/api/publishing',json={'action':'settings'}).status_code,403)
        self.bridge.assert_not_called()
    def test_public_enqueue_action_is_not_exposed_by_owner_route(self):
        self.assertEqual(self.client.post('/admin/api/publishing',json={'action':'enqueue','items':[]}).status_code,400)
        self.bridge.assert_not_called()
    def test_settings_and_checks_use_authenticated_bridge_contract(self):
        value={'action':'settings','config':{'enabled':False,'revision':3}}
        self.assertEqual(self.client.post('/admin/api/publishing',json=value).status_code,200)
        self.bridge.assert_called_once();self.assertEqual(self.bridge.call_args.kwargs['payload'],value)
    def test_preview_uses_saved_headlines_and_never_calls_sender_or_bridge(self):
        result=self.client.post('/admin/api/publishing',json={'action':'preview','config':{'region':'India','include_brief':True,'format':'digest'}})
        self.assertEqual(result.status_code,200);self.assertIn('Original brief',result.json['text'])
        self.assertEqual('https://publisher.example/story',result.json['posts'][0]['url']);self.bridge.assert_not_called()
    def test_scheduled_refresh_handoff_only_after_archive_confirmation(self):
        import threading
        common=ModuleType('services.common');common.now_iso=lambda:'2026-11-06T00:00:00+00:00'
        handoff=ModuleType('services.telegram_publishing');handoff.enqueue_snapshot=Mock(return_value={'queued':2})
        with patch.dict(sys.modules,{'services.common':common,'services.telegram_publishing':handoff}):
            path=Path(__file__).parents[1]/'services/scheduled_news.py'
            spec=importlib.util.spec_from_file_location('publishing_schedule_test',path);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
            result={'status':'ok','items':[],'sources':[],'updated_at':'now'}
            cache=SimpleNamespace(get=lambda *a,**k:None,set=Mock())
            news=SimpleNamespace(lock=threading.Lock(),cache=cache,key='news',ttl=300,load=lambda old:dict(result))
            archive=SimpleNamespace(wait_until_idle=lambda **k:False,query=lambda p:{'total':0})
            app=SimpleNamespace(extensions={'market_services':{'news':news},'news_history':archive,'site_settings':SimpleNamespace(refresh=lambda:None,apply=lambda **kw:None)})
            job=module.ScheduledNewsRefresh(app);job._run();handoff.enqueue_snapshot.assert_not_called()
            archive.wait_until_idle=lambda **k:True;job._run();handoff.enqueue_snapshot.assert_called_once()
            self.assertEqual(job.snapshot()['status'],'completed')
            handoff.enqueue_snapshot.side_effect=OSError();job._run()
            self.assertEqual(job.snapshot()['status'],'completed')
            self.assertEqual(job.snapshot()['telegram_publishing'],{'status':'unavailable'})
    def test_disabled_handoff_does_not_upload_the_news_snapshot(self):
        self.bridge.return_value={'delivery_unlocked':False,'config':{'enabled':False}}
        result=self.module.enqueue_snapshot(self.app,{'items':[{'headline':'x'}]})
        self.assertEqual(result['reason'],'paused');self.assertEqual(self.bridge.call_count,1)
        self.assertFalse(self.bridge.call_args.kwargs)
    def test_enabled_handoff_uses_only_article_fields(self):
        self.bridge.side_effect=[{'delivery_unlocked':True,'config':{'enabled':True}},{'queued':1}]
        result=self.module.enqueue_snapshot(self.app,{'items':[{'headline':'x','url':'https://example.com','_internal':'private'}]})
        self.assertEqual(result['queued'],1)
        payload=self.bridge.call_args.kwargs['payload'];self.assertEqual(payload['action'],'enqueue')
        self.assertNotIn('_internal',payload['items'][0])


    def test_secondary_only_enabled_still_receives_scheduled_snapshot(self):
        self.bridge.side_effect=[{'delivery_unlocked':True,'enabled_any':True,'config':{'enabled':False}}, {'queued':1}]
        result=self.module.enqueue_snapshot(self.app,{'items':[{'headline':'x'}]})
        self.assertEqual(result['queued'],1)
        self.assertEqual(self.bridge.call_args.kwargs['payload']['action'],'enqueue')
