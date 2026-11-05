"""Coordinated flow tests: real private storage, fake Brevo, no network or email."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
from types import SimpleNamespace
from datetime import datetime, timezone, timedelta
from unittest.mock import patch
from uuid import uuid4
import pytest
from bs4 import BeautifulSoup
from sqlalchemy import create_engine, MetaData, insert, select
from app import create_app
from services.email_digest import EmailDigestService, opaque_token, fingerprint
from services.email_provider import BrevoProvider, ProviderFailure, EmailConfigurationError

ORIGIN='https://news69.onrender.com'
BRIDGE=Path(os.environ.get('NEWS69_EMAIL_BRIDGE_PATH',str(Path(__file__).resolve().parents[2]/'bridge/k69-telegram-bot/app')))


def load_module(name,path):
    spec=importlib.util.spec_from_file_location(name,path)
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    return module


class FakeBrevo(BrevoProvider):
    def __init__(self,config):
        super().__init__(config);self.calls=[];self.posted=[];self.accepted={};self.next_outcomes=[]
        self.free=True;self.owner_active=True;self.credits=300
    def request(self,method,path,payload=None):
        self.calls.append((method,path))
        if path=='/account':return 200,{'plan':[{'type':'free' if self.free else 'subscription','creditsType':'sendLimit','credits':max(0,self.credits-len(self.accepted))}],'relay':{'enabled':True}}
        if path=='/senders':return 200,{'senders':[{'email':self.config['BREVO_SENDER_EMAIL'],'active':True},{'email':self.config['EMAIL_OWNER_EMAIL'],'active':self.owner_active}]}
        assert path=='/smtp/email' and method=='POST'
        self.posted.append(payload)
        key=payload['headers']['idempotencyKey']
        if key in self.accepted:return 400,{'code':'duplicate_parameter'}
        if self.next_outcomes:
            outcome=self.next_outcomes.pop(0)
            if outcome=='accepted_timeout':
                self.accepted[key]='<'+key+'@fake.invalid>'
                raise ProviderFailure('transport_timeout',retry=True)
            if outcome=='429':return 429,{'_retry_after_seconds':120}
            if outcome=='500':return 500,{}
        ident='<'+key+'@fake.invalid>';self.accepted[key]=ident
        return 201,{'messageId':ident}


@pytest.fixture
def flow(tmp_path,monkeypatch):
    if not (BRIDGE/'news69_email.py').exists():pytest.skip('Set NEWS69_EMAIL_BRIDGE_PATH to the coordinated bridge source')
    # Reject accidental real external traffic even if a mock is inadvertently removed.
    monkeypatch.setattr('services.http.BoundedSession.request',lambda *a,**k: (_ for _ in ()).throw(AssertionError('Live network is forbidden in email tests')))
    backend=load_module('digest_storage',BRIDGE/'news69_email.py')
    history=load_module('digest_history',BRIDGE/'news_history.py')
    engine=create_engine('sqlite:///'+str(tmp_path/'email.sqlite'),connect_args={'check_same_thread':False})
    meta=MetaData();store=SimpleNamespace(engine=engine,email_tables=backend.email_tables(meta),news_history=history.history_table(meta))
    meta.create_all(engine);backend.seed(store)
    clock=[datetime(2026,11,5,14,20,tzinfo=timezone.utc)]
    class FrozenDateTime(datetime):
        @classmethod
        def now(cls,tz=None):return clock[0].astimezone(tz) if tz else clock[0].replace(tzinfo=None)
    monkeypatch.setattr('services.email_digest.datetime',FrozenDateTime)
    app=create_app({'TESTING':True,'NEWS69_ADMIN_BRIDGE_SECRET':'bridge-test-only-'*4,
        'EMAIL_DELIVERY_ENABLED':True,'BREVO_API_KEY':'test-api-key-not-real',
        'BREVO_SENDER_EMAIL':'news@example.com','EMAIL_OWNER_EMAIL':'owner@example.com',
        'EMAIL_POSTAL_ADDRESS':'Fixture address — not a real sender',
        'EMAIL_TOKEN_SECRET':'token-test-only-'*4,'EMAIL_TASK_SECRET':'task-test-only-'*4,
        'EMAIL_WEBHOOK_SECRET':'webhook-test-only-'*4,'NEWS_REFRESH_SECRET':'existing-news-secret-'*3})
    svc=app.extensions['email_digest'];svc.provider=FakeBrevo(app.config)
    def storage(action,data=None):return backend.dispatch(store,action,data,now=clock[0])
    svc.storage=storage;svc.start=lambda:{'status':'queued','accepted':True}
    client=app.test_client()
    source=next(feed.id for feed in app.extensions['market_services']['news'].feeds if feed.enabled)
    def add_news(count=3):
        with engine.begin() as conn:
            for index in range(count):
                url='https://example.com/story/'+str(uuid4())
                conn.execute(insert(store.news_history).values(key=fingerprint(url),source_id=source,source='Example Publisher',
                    headline='Market development '+str(index)+' '+uuid4().hex[:8],summary='The publisher reports on corporate earnings and economic releases, with details from the latest statements and market participants.',
                    url=url,region='US',published_at=(clock[0]-timedelta(hours=1)).isoformat(),
                    collected_at=(clock[0]-timedelta(minutes=1)).isoformat(),sort_at=(clock[0]-timedelta(hours=1)).isoformat()))
    def signup(address='reader@example.com',consent=True):
        response=client.get('/api/email/form',base_url=ORIGIN)
        token=response.json['csrf']
        response=client.post('/api/email/subscribe',base_url=ORIGIN,json={'email':address,'consent':consent},headers={'Origin':ORIGIN,'X-CSRF-Token':token})
        return response,token
    def run():
        with app.app_context():return svc.run()
    def rows(name):
        with engine.connect() as conn:return [dict(r) for r in conn.execute(select(store.email_tables[name])).mappings()]
    def confirm(address='reader@example.com'):
        sub=next(row for row in rows('subscribers') if row['email']==address)
        token=opaque_token(app.config['EMAIL_TOKEN_SECRET'],'confirm',sub['generation'],int(datetime.fromisoformat(sub['confirmation_expires']).timestamp()))
        csrf=client.get('/api/email/form',base_url=ORIGIN).json['csrf']
        return client.post('/api/email/confirm',base_url=ORIGIN,json={'token':token},headers={'Origin':ORIGIN,'X-CSRF-Token':csrf})
    def enable(time='20:00',zone='Asia/Kolkata'):
        settings=storage('status')['settings']
        return storage('settings',{'revision':settings['revision'],'enabled':True,'send_time':time,'timezone':zone})
    return SimpleNamespace(app=app,client=client,svc=svc,store=store,backend=backend,clock=clock,
        signup=signup,run=run,rows=rows,confirm=confirm,enable=enable,add_news=add_news,storage=storage)


def test_button_consent_and_owner_access(flow):
    home=flow.client.get('/',base_url=ORIGIN);soup=BeautifulSoup(home.data,'html.parser')
    assert soup.select_one('#refresh-news').find_next_sibling('button')['id']=='email-subscribe-open'
    assert not soup.select_one('#email-consent').has_attr('checked')
    assert soup.select_one('#email-address')['type']=='email'
    for path in ('/admin/api/email','/admin/api/email/preview'):
        assert flow.client.get(path,base_url=ORIGIN).status_code==401
    response,_=flow.signup(consent=False);assert response.status_code==400
    assert flow.rows('subscribers')==[]
    response=flow.client.post('/api/email/subscribe',base_url=ORIGIN,json={'email':'reader@example.com','consent':True},headers={'Origin':ORIGIN})
    assert response.status_code==403


def test_full_flow_schedule_duplicate_and_no_new_news(flow):
    flow.add_news();response,_=flow.signup();assert response.status_code==202
    assert flow.rows('subscribers')[0]['status']=='pending'
    first=flow.run();assert first['processed']==1
    assert len(flow.svc.provider.posted)==1 and flow.svc.provider.posted[0]['to']==[{'email':'reader@example.com'}]
    assert flow.confirm().json['ok']
    flow.enable();assert flow.run()['processed']==0 # before 8 PM IST
    flow.clock[0]=flow.clock[0].replace(hour=14,minute=31)
    assert flow.run()['processed']==1
    digest=flow.svc.provider.posted[-1]
    assert 'Example Publisher' in digest['htmlContent'] and 'Not investment advice.' in digest['htmlContent']
    assert len(digest['to'])==1 and 'List-Unsubscribe' in digest['headers']
    assert flow.run()['processed']==0
    assert len(flow.svc.provider.accepted)==2 # one confirmation and one daily digest
    # Fresh worker/process object, same persistent storage.
    fresh=EmailDigestService(flow.app);fresh.storage=flow.storage;fresh.provider=flow.svc.provider
    with flow.app.app_context():assert fresh.run()['processed']==0
    flow.clock[0]+=timedelta(days=1)
    assert flow.run()['processed']==0
    assert flow.rows('editions')[-1]['status']=='empty'


def test_confirmation_expiry_and_no_enumeration(flow):
    first,_=flow.signup();second,_=flow.signup()
    assert first.status_code==second.status_code==202 and first.json==second.json
    assert len(flow.rows('messages'))==1
    flow.clock[0]+=timedelta(hours=25)
    assert flow.confirm().json['ok'] is False
    assert flow.rows('subscribers')[0]['status']=='pending'


def test_unsubscribe_immediate_and_before_claimed_send(flow):
    flow.add_news();flow.signup();flow.run();flow.confirm();flow.enable('00:00')
    flow.storage('prepare',{'brand':flow.svc.brand()})
    message=flow.storage('claim')['message'];assert message['kind']=='digest'
    sub=flow.rows('subscribers')[0]
    raw=opaque_token(flow.app.config['EMAIL_TOKEN_SECRET'],'unsubscribe',sub['generation'])
    # RFC 8058 token-authorized POST needs no owner authentication or Origin header.
    response=flow.client.post('/api/email/unsubscribe?token='+raw,base_url=ORIGIN,data='List-Unsubscribe=One-Click')
    assert response.status_code==200
    with flow.app.app_context():payload,unsub=flow.svc.render_job(message)
    allowed=flow.storage('guard',{'id':message['id'],'lease':message['lease'],'body_hash':fingerprint(json.dumps(payload,sort_keys=True,separators=(',',':'))),'provider_remaining':300,'unsubscribe_hash':unsub})
    assert not allowed['allowed']
    assert flow.rows('subscribers')[0]['status']=='unsubscribed'
    assert flow.run()['processed']==0
    assert len(flow.svc.provider.posted)==1
    assert flow.client.post('/api/email/unsubscribe?token='+raw,base_url=ORIGIN).json==response.json


def test_timeout_retry_same_key_and_provider_dedup(flow):
    flow.signup();flow.svc.provider.next_outcomes=['accepted_timeout']
    flow.run();assert len(flow.svc.provider.accepted)==1
    flow.clock[0]+=timedelta(minutes=2)
    flow.run();assert len(flow.svc.provider.accepted)==1
    assert flow.svc.provider.posted[0]==flow.svc.provider.posted[1]
    assert flow.rows('messages')[0]['status']=='accepted_unknown'
    assert len(flow.rows('quota'))==2 # conservatively count both attempts


def test_429_retry_and_quota_counts_confirmation(flow):
    flow.signup();flow.svc.provider.next_outcomes=['429']
    flow.run();assert flow.rows('messages')[0]['status']=='retry'
    assert len(flow.rows('quota'))==1
    assert flow.run()['processed']==0
    flow.clock[0]+=timedelta(minutes=2)
    flow.run();assert len(flow.svc.provider.accepted)==1
    assert len(flow.rows('quota'))==2


def test_no_replay_after_worker_dies_in_send(flow):
    flow.signup();message=flow.storage('claim')['message']
    with flow.app.app_context():payload,unsub=flow.svc.render_job(message)
    assert flow.storage('guard',{'id':message['id'],'lease':message['lease'],'body_hash':fingerprint(json.dumps(payload,sort_keys=True,separators=(',',':'))),'provider_remaining':300,'unsubscribe_hash':unsub,'confirmation_hash':flow.rows('subscribers')[0]['confirmation_hash']})['allowed']
    flow.clock[0]+=timedelta(seconds=121)
    assert flow.storage('claim')['message'] is None
    assert flow.rows('messages')[0]['status']=='uncertain'
    assert flow.run()['processed']==0
    assert flow.svc.provider.posted==[]


def test_webhook_auth_replay_complaint_and_suppression(flow):
    flow.signup();flow.run();flow.confirm()
    message=flow.rows('messages')[0];provider_id=message['provider_id']
    event={'event':'spam','email':'reader@example.com','message-id':provider_id,'id':1,'ts_event':100}
    assert flow.client.post('/api/email/webhook',json=event,base_url=ORIGIN).status_code==401
    auth={'Authorization':'Bearer '+flow.app.config['EMAIL_WEBHOOK_SECRET']}
    for _ in range(2):assert flow.client.post('/api/email/webhook',json=event,base_url=ORIGIN,headers=auth).status_code==200
    assert len(flow.rows('events'))==1 and flow.rows('subscribers')[0]['status']=='complaint'
    flow.clock[0]+=timedelta(hours=2)
    original,_=flow.signup();assert original.status_code==202
    assert flow.rows('subscribers')[0]['status']=='complaint'
    sub=flow.rows('subscribers')[0];raw=opaque_token(flow.app.config['EMAIL_TOKEN_SECRET'],'unsubscribe',sub['generation'])
    flow.storage('unsubscribe',{'token_hash':fingerprint(raw)})
    assert flow.rows('subscribers')[0]['status']=='complaint'


def owner_login(flow):
    with patch('admin.bridge',return_value={'ok':True}):
        response=flow.client.post('/admin/api/session',base_url=ORIGIN,json={'ticket':'existing-ticket-'+'a'*32},headers={'Origin':ORIGIN})
        assert response.status_code==200
    with flow.client.session_transaction(base_url=ORIGIN) as sess:return sess['csrf']


def test_owner_csrf_schedule_preview_and_test_gate(flow):
    flow.add_news();token=owner_login(flow)
    headers={'Origin':ORIGIN,'X-CSRF-Token':token}
    state=flow.client.get('/admin/api/email',base_url=ORIGIN).json
    assert 'reader@example.com' not in json.dumps(state)
    settings={'revision':state['settings']['revision'],'enabled':True,'send_time':'20:30','timezone':'Asia/Kolkata'}
    assert flow.client.post('/admin/api/email/settings',base_url=ORIGIN,json=settings).status_code==403
    assert flow.client.post('/admin/api/email/settings',base_url=ORIGIN,json=settings,headers=headers).status_code==200
    assert flow.storage('status')['settings']['send_time']=='20:30'
    count=len(flow.svc.provider.posted)
    preview=flow.client.get('/admin/api/email/preview',base_url=ORIGIN)
    assert preview.status_code==200 and b'Preview only' in preview.data and len(flow.svc.provider.posted)==count
    assert "frame-ancestors 'self'" in preview.headers['Content-Security-Policy']
    flow.app.config['EMAIL_DELIVERY_ENABLED']=False
    response=flow.client.post('/admin/api/email/test',base_url=ORIGIN,json={'request_id':str(uuid4())},headers=headers)
    assert response.status_code==503 and len(flow.svc.provider.posted)==count
    flow.app.config['EMAIL_DELIVERY_ENABLED']=True
    flow.svc.provider.verify(owner_test=True)
    response=flow.client.post('/admin/api/email/test',base_url=ORIGIN,json={'request_id':str(uuid4())},headers=headers)
    assert response.status_code==202
    flow.run();assert flow.svc.provider.posted[-1]['to']==[{'email':'owner@example.com'}]
    assert len(flow.rows('subscribers'))==0 # owner test never subscribes anyone


def test_kill_switch_no_emails_and_existing_jobs_unchanged(flow):
    flow.app.config['EMAIL_DELIVERY_ENABLED']=False
    count=len(flow.svc.provider.calls)
    assert flow.run()['status']=='paused' and len(flow.svc.provider.calls)==count
    assert flow.client.post('/api/tasks/send-digest',base_url=ORIGIN).status_code==401
    auth={'Authorization':'Bearer '+flow.app.config['EMAIL_TASK_SECRET']}
    assert flow.client.post('/api/tasks/send-digest',base_url=ORIGIN,headers=auth).status_code==503
    rules={r.rule for r in flow.app.url_map.iter_rules()}
    assert {'/api/tasks/refresh-news','/api/quotes','/api/events','/api/telegram','/admin/api/session','/admin/login'}<=rules
    assert flow.app.config['NEWS_REFRESH_SECRET']=='existing-news-secret-'*3


def test_provider_free_plan_and_verified_owner_guards(flow):
    provider=flow.svc.provider
    provider.free=False
    with pytest.raises(EmailConfigurationError):provider.verify()
    provider.free=True;provider.owner_active=False;provider.sender_cache=None
    with pytest.raises(EmailConfigurationError):provider.verify(owner_test=True)
    provider.owner_active=True;provider.sender_cache=None;provider.credits=0
    assert provider.verify()['remaining']==0


def test_rolling_quota_and_parallel_reservations(flow):
    now=flow.clock[0]
    with flow.store.engine.begin() as conn:
        conn.execute(insert(flow.store.email_tables['quota']),[{'id':str(uuid4()),'message_id':'fixture','reserved_at':now.isoformat()} for _ in range(299)])
    messages=[]
    for _ in range(2):
        flow.storage('test',{'recipient':'owner@example.com','request_id':str(uuid4()),'payload':{}})
        messages.append(flow.storage('claim')['message'])
    from concurrent.futures import ThreadPoolExecutor
    def reserve(message):return flow.storage('guard',{'id':message['id'],'lease':message['lease'],'body_hash':'a'*64,'provider_remaining':300})['allowed']
    with ThreadPoolExecutor(max_workers=2) as pool:results=list(pool.map(reserve,messages))
    assert sorted(results)==[False,True]
    assert len(flow.rows('quota'))==300
    assert flow.storage('status')['allowance']['remaining_local']==0


def test_large_digest_short_selection_and_no_invented_briefs(flow):
    flow.add_news(25)
    with flow.app.app_context():html,data=flow.svc.preview()
    assert len(data['items'])==20 and data['total']==25 and 'more stories' in html
    data['items'][0]['summary']=''
    data['items'][0]['published_at']=None
    data['items'][0]['headline']='<script>alert(1)</script> Market story'
    with flow.app.app_context():payload,_=flow.svc.render_job({'id':str(uuid4()),'kind':'test','recipient':'owner@example.com','payload':data})
    assert '<script>' not in payload['htmlContent']
    assert 'Publication time unavailable' in payload['htmlContent']
    assert 'Summary unavailable' not in payload['htmlContent']
    assert len(payload['htmlContent'].encode())<=65000


@pytest.mark.parametrize('event,state',[('hard_bounce','bounced'),('invalid_email','bounced'),('soft_bounce','confirmed'),('unsubscribed','unsubscribed')])
def test_provider_payload_event_names_and_late_delivery(flow,event,state):
    flow.signup();flow.run();flow.confirm()
    message=flow.rows('messages')[0]
    data={'event':event,'email':'reader@example.com','message-id':message['provider_id'],'id':88,'ts_event':100}
    flow.storage('webhook',data)
    assert flow.rows('subscribers')[0]['status']==state
    flow.storage('webhook',{**data,'event':'delivered','ts_event':101})
    assert flow.rows('subscribers')[0]['status']==state
    if state!='confirmed':assert flow.rows('messages')[0]['status']==state


def test_confirmation_rate_limits_and_generic_response(flow):
    first,_=flow.signup()
    for index in range(25):
        response,_=flow.signup('reader'+str(index)+'@example.com')
        assert response.status_code==202 and response.json==first.json
    assert len(flow.rows('messages'))==20
    flow.clock[0]+=timedelta(hours=1,seconds=1)
    for _ in range(3):
        flow.signup();flow.clock[0]+=timedelta(hours=1,seconds=1)
    assert len([m for m in flow.rows('messages') if m['recipient']=='reader@example.com'])==3


def test_explicit_resubscription_requires_new_confirmation(flow):
    flow.signup();flow.run();flow.confirm()
    sub=flow.rows('subscribers')[0]
    old=opaque_token(flow.app.config['EMAIL_TOKEN_SECRET'],'unsubscribe',sub['generation'])
    flow.storage('unsubscribe',{'token_hash':fingerprint(old)})
    assert flow.confirm().json['ok'] is False
    flow.clock[0]+=timedelta(hours=2)
    flow.signup();assert flow.rows('subscribers')[0]['status']=='pending'
    assert flow.rows('subscribers')[0]['generation']!=sub['generation']
    assert flow.confirm().json['ok'] is True
    flow.storage('unsubscribe',{'token_hash':fingerprint(old)})
    assert flow.rows('subscribers')[0]['status']=='confirmed'


def test_private_responses_and_token_rotation(flow):
    response,_=flow.signup();flow.run()
    sub=flow.rows('subscribers')[0]
    old=opaque_token(flow.app.config['EMAIL_TOKEN_SECRET'],'unsubscribe',sub['generation'])
    flow.app.config['EMAIL_TOKEN_SECRET']='rotated-test-secret-only-'*3
    assert flow.client.post('/api/email/unsubscribe?token='+old,base_url=ORIGIN).status_code==200
    assert flow.rows('subscribers')[0]['status']=='unsubscribed'
    for path in ('/email/confirm','/email/unsubscribe','/api/email/form'):
        reply=flow.client.get(path,base_url=ORIGIN)
        assert 'no-store' in reply.headers['Cache-Control']
        assert reply.headers['Referrer-Policy']=='no-referrer'
        assert b'reader@example.com' not in reply.data


def test_owner_test_cap_is_durable_and_idempotent(flow):
    first=str(uuid4())
    for key in (first,str(uuid4()),str(uuid4())):
        flow.storage('test',{'recipient':'owner@example.com','request_id':key,'payload':{}})
    assert flow.storage('test',{'recipient':'owner@example.com','request_id':first,'payload':{}})['ok']
    with pytest.raises(ValueError):flow.storage('test',{'recipient':'owner@example.com','request_id':str(uuid4()),'payload':{}})
    assert len(flow.rows('messages'))==3
