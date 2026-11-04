import json
from unittest import TestCase
from unittest.mock import patch
from app import create_app
from services.telegram import TelegramService
from services.cache import MemoryTTLCache


class TelegramSourceTests(TestCase):
    def test_mixed_sources_keep_identity_and_reject_mismatched_ids(self):
        payload={'status':'ok','channel':'othernews','items':[
            {'id':'12','channel':'news69k','message_id':'12','text':'old'},
            {'id':'othernews:12','channel':'othernews','message_id':'12','text':'new'},
            {'id':'othernews:13','channel':'news69k','message_id':'13','text':'invalid'}]}
        with patch('services.telegram.fetch',return_value=json.dumps(payload).encode()):
            value=TelegramService(MemoryTTLCache()).snapshot()
        self.assertEqual(value['channel'],'othernews');self.assertEqual(len(value['items']),2)
        self.assertEqual(value['items'][0]['url'],'https://t.me/news69k/12')
        self.assertEqual(value['items'][1]['url'],'https://t.me/othernews/12')
    def test_source_save_requires_session_csrf_and_forwards_revision(self):
        app=create_app({'TESTING':True,'NEWS69_ADMIN_BRIDGE_SECRET':'x'*48,'ADMIN_ORIGIN':'https://news69.onrender.com'})
        client=app.test_client();origin={'Origin':'https://news69.onrender.com'}
        self.assertEqual(client.post('/admin/api/telegram/source',json={}).status_code,401)
        with patch('admin.bridge',return_value={'ok':True}):
            client.post('/admin/api/session',json={'ticket':'x'*32},headers=origin)
        with client.session_transaction() as session: token=session['csrf']
        self.assertEqual(client.post('/admin/api/telegram/source',json={},headers=origin).status_code,403)
        with patch('admin.bridge',return_value={'ok':True,'source':{'channel':'othernews','revision':1}}) as bridge:
            result=client.post('/admin/api/telegram/source',json={'channel':'othernews','revision':0},headers={**origin,'X-CSRF-Token':token})
        self.assertEqual(result.status_code,200)
        self.assertEqual(bridge.call_args.kwargs['payload'],{'action':'source','channel':'othernews','revision':0})
