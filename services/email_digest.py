"""Digest composition, opaque links, and bounded workers using private bridge storage."""
from datetime import datetime, timezone, timedelta
import base64
import hashlib
import hmac
import json
import logging
import re
from threading import Lock, Thread
from time import monotonic
from uuid import uuid4
from urllib.parse import quote, urlsplit
from zoneinfo import ZoneInfo
from services.admin_settings import bridge
from services.email_provider import BrevoProvider, EmailConfigurationError
from services.news import plain_text
from services.articles import useful_excerpt

log=logging.getLogger(__name__)
CONSENT_VERSION='news69-twice-daily-v2'


def email_address(value):
    if not isinstance(value,str) or len(value)>254 or not re.fullmatch(r'[^\s<>@\x00-\x1f]+@[^\s<>@\x00-\x1f]+\.[^\s<>@\x00-\x1f]+',value):
        raise ValueError('Enter a valid email address')
    return value.strip().casefold()


def load_email_config(config, environ):
    flag=environ.get('EMAIL_DELIVERY_ENABLED','false').strip().lower()
    if flag not in ('false','true'):raise ValueError('EMAIL_DELIVERY_ENABLED must be true or false')
    config['EMAIL_DELIVERY_ENABLED']=flag=='true'
    for key in ('BREVO_API_KEY','BREVO_SENDER_EMAIL','EMAIL_OWNER_EMAIL','EMAIL_TOKEN_SECRET',
                'EMAIL_TASK_SECRET','EMAIL_WEBHOOK_SECRET','EMAIL_POSTAL_ADDRESS'):
        config[key]=environ.get(key,'').strip()
    config['BREVO_SENDER_NAME']=environ.get('BREVO_SENDER_NAME','News 69').strip()
    if not 1<=len(config['BREVO_SENDER_NAME'])<=80 or re.search(r'[\r\n]',config['BREVO_SENDER_NAME']):
        raise ValueError('Invalid email sender name')
    for key in ('BREVO_SENDER_EMAIL','EMAIL_OWNER_EMAIL'):
        if config[key]:config[key]=email_address(config[key])
    for key in ('EMAIL_TOKEN_SECRET','EMAIL_TASK_SECRET','EMAIL_WEBHOOK_SECRET'):
        if config[key] and len(config[key])<32:raise ValueError(key+' must contain at least 32 random characters')
    origin=config['ADMIN_ORIGIN'].rstrip('/')
    parsed=urlsplit(origin)
    if parsed.scheme!='https' or not parsed.hostname or parsed.username or parsed.password or parsed.path or parsed.query or parsed.fragment:
        raise ValueError('Email links require a canonical HTTPS ADMIN_ORIGIN')
    config['EMAIL_SITE_URL']=origin


def fingerprint(value):
    return hashlib.sha256(value.encode()).hexdigest()


def opaque_token(secret,purpose,generation,expires=''):
    data='.'.join((purpose,generation,str(expires)))
    signature=hmac.new(secret.encode(),data.encode(),hashlib.sha256).hexdigest()
    return generation+'.'+str(expires)+'.'+signature


def safe_items(items):
    result=[]
    for item in items:
        parsed=urlsplit(item.get('url',''))
        if parsed.scheme not in ('https','http') or not parsed.hostname or parsed.username or parsed.password:
            continue
        headline=plain_text(item.get('headline'),240,45)
        brief=plain_text(item.get('summary'),220,35)
        if not headline:continue
        if not useful_excerpt(brief,headline):brief=''
        result.append({**item,'headline':headline,'summary':brief,'source':plain_text(item.get('source'),120,20)})
    return result


def formatted_time(value,zone):
    try:
        stamp=datetime.fromisoformat(value)
        if stamp.tzinfo is None:raise ValueError()
        return stamp.astimezone(ZoneInfo(zone)).strftime('%d %b %Y, %I:%M %p')+' '+zone
    except (ValueError,TypeError):return 'Publication time unavailable'


class EmailDigestService:
    def __init__(self,app):
        self.app=app;self.config=app.config;self.provider=BrevoProvider(app.config)
        self.lock=Lock();self.worker_state={'status':'idle'}

    def storage(self,action,data=None):
        return bridge(self.config,'email/'+action,method='POST',payload=data or {})

    def brand(self):
        from services.admin_settings import DEFAULT_SETTINGS
        values={**DEFAULT_SETTINGS,**self.app.extensions['site_settings'].value.get('settings',{})}
        return {'name':plain_text(values['name'],60,30),'notice':values['notice'],
                'source_ids':[feed.id for feed in self.app.extensions['market_services']['news'].feeds if feed.enabled]}

    def requirements(self):
        missing=self.provider.missing()
        if not self.config.get('NEWS69_ADMIN_BRIDGE_SECRET'):missing.append('NEWS69_ADMIN_BRIDGE_SECRET')
        return missing

    def subscribe(self,email,actor_hash):
        generation=uuid4().hex
        expires=(datetime.now(timezone.utc)+timedelta(hours=24)).replace(microsecond=0)
        secret=self.config['EMAIL_TOKEN_SECRET']
        confirmation=opaque_token(secret,'confirm',generation,int(expires.timestamp()))
        unsubscribe=opaque_token(secret,'unsubscribe',generation)
        return self.storage('register',{'email':email,'actor_hash':actor_hash,'consent':True,
            'consent_version':CONSENT_VERSION,'generation':generation,'confirmation_hash':fingerprint(confirmation),
            'confirmation_expires':expires.isoformat(),'unsubscribe_hash':fingerprint(unsubscribe),'brand':self.brand()})

    def render_job(self,message,*,preview=False):
        data=message['payload'];kind=message['kind'];generation=message.get('generation') or 'preview'
        secret=self.config.get('EMAIL_TOKEN_SECRET') or 'preview-only-not-a-valid-subscription-key'
        unsubscribe=opaque_token(secret,'unsubscribe',generation)
        site=self.config['EMAIL_SITE_URL'];zone=data.get('timezone','Asia/Kolkata')
        expiry=data.get('confirmation_expires')
        confirmation=opaque_token(secret,'confirm',generation,int(datetime.fromisoformat(expiry).timestamp()) if expiry else 'preview')
        all_items=safe_items(data.get('items',[]))
        values={'name':data.get('name','News 69'),'site_url':site,'items':all_items[:20],
                'total':len(all_items),'notice':data.get('notice','Not investment advice.'),
                'cutoff':formatted_time(data.get('cutoff'),zone),'zone':zone,'send_time':data.get('send_time','20:00'),
                'window_start':formatted_time(data.get('window_start'),zone),
                'window_end':formatted_time(data.get('window_end'),zone),
                'slot_label':data.get('slot_id','evening').title(),
                'schedule_times':', '.join(slot.get('send_time','') for slot in data.get('slots',[])) or data.get('send_time','08:00 and 20:00'),
                'published':lambda value:formatted_time(value,zone),
                'unsubscribe_url':site+'/email/unsubscribe#token='+quote(unsubscribe),
                'confirmation_url':site+'/email/confirm#token='+quote(confirmation),
                'postal_address':self.config.get('EMAIL_POSTAL_ADDRESS',''),
                'preview':preview,'test':kind=='test'}
        template='email/confirmation_email.html' if kind=='confirmation' else 'email/digest_email.html'
        html=self.app.jinja_env.get_template(template).render(**values)
        while len(html.encode('utf-8'))>65000 and len(values['items'])>1:
            values['items'].pop()
            html=self.app.jinja_env.get_template(template).render(**values)
        if kind=='confirmation':
            subject=values['name']+' — confirm your daily news subscription'
            text='Confirm your '+values['name']+' subscription: '+values['confirmation_url']+'\nThis link expires in 24 hours. Ignore this email if you did not request it.'
        else:
            subject=('[TEST] ' if kind=='test' else '')+values['name']+' — '+values['slot_label'].lower()+' news · '+values['cutoff']
            lines=[subject,'']
            for item in values['items']:
                lines.extend([item['headline'],item['source']+' · '+values['published'](item.get('published_at'))])
                if item['summary']:lines.append(item['summary'])
                lines.extend([item['url'],''])
            lines.extend(['More news: '+site,values['notice'],'Unsubscribe: '+values['unsubscribe_url'],values['postal_address']])
            text='\n'.join(lines)
        payload={'sender':{'name':self.config['BREVO_SENDER_NAME'],'email':self.config.get('BREVO_SENDER_EMAIL','')},
                 'to':[{'email':message['recipient']}],'subject':subject,'htmlContent':html,'textContent':text,
                 'tags':['news69-email','news69-'+message['id']],
                 'headers':{'idempotencyKey':message['id'],
                            'List-Unsubscribe':'<'+site+'/api/email/unsubscribe?token='+quote(unsubscribe)+'>',
                            'List-Unsubscribe-Post':'List-Unsubscribe=One-Click'}}
        if kind!='confirmation' and len(all_items)>len(values['items']):
            lines=[values['name']+' — '+values['slot_label']+' digest',
                   'Publication range: '+values['window_start']+' to '+values['window_end'],
                   'Times are in '+zone+'; the end time is exclusive.', '']
            for item in all_items:
                lines.extend([item['headline'],item['source']+' · '+values['published'](item.get('published_at'))])
                if item['summary']:lines.append(item['summary'])
                lines.extend([item['url'],''])
            lines.extend([site,values['notice']])
            full='\n'.join(lines).encode('utf-8')
            if len(full)>12000000:raise EmailConfigurationError('The complete digest exceeds the safe email attachment size')
            payload['attachment']=[{'name':'news69-'+data.get('slot_id','evening')+'-all-stories.txt',
                                    'content':base64.b64encode(full).decode('ascii')}]
        return payload,fingerprint(unsubscribe)

    def preview(self,kind='digest',slot_id='evening'):
        data=self.storage('preview',{'brand':self.brand(),'slot_id':slot_id}) if kind!='confirmation' else self.brand()
        if kind=='confirmation':data['confirmation_expires']=(datetime.now(timezone.utc)+timedelta(hours=24)).isoformat()
        if kind!='confirmation':data['items']=safe_items(data.get('items',[]))
        payload,_=self.render_job({'id':'00000000-0000-0000-0000-000000000000','kind':kind,
            'generation':'preview','recipient':'preview@example.invalid','payload':data},preview=True)
        return payload['htmlContent'],data

    def start(self):
        if not self.lock.acquire(blocking=False):return {'status':'running','accepted':False}
        self.worker_state={'status':'running','started_at':datetime.now(timezone.utc).isoformat()}
        def work():
            try:
                with self.app.app_context():self.worker_state={**self.run(),**{'finished_at':datetime.now(timezone.utc).isoformat()}}
            except Exception as error:
                log.warning('Email worker stopped (%s)',type(error).__name__)
                self.worker_state={'status':'failed','error':'email_worker_failed'}
            finally:self.lock.release()
        try:Thread(target=work,daemon=True,name='news69-email-worker').start()
        except Exception:
            self.lock.release();raise
        return {'status':'running','accepted':True}

    def run(self):
        if not self.provider.live_ready() or self.requirements():
            return {'status':'paused','reason':'delivery_not_enabled_or_configured','processed':0}
        self.provider.verify()
        self.storage('prepare',{'brand':self.brand()})
        processed=0
        for _ in range(20):
            account=self.provider.verify(fresh=True)
            if account['remaining']<=0:break
            message=self.storage('claim').get('message')
            if not message:break
            if message['kind']=='test':self.provider.verify(owner_test=True)
            payload,unsubscribe_hash=self.render_job(message)
            signature=fingerprint(json.dumps(payload,sort_keys=True,separators=(',',':')))
            guard=self.storage('guard',{'id':message['id'],'lease':message['lease'],'body_hash':signature,
                'provider_remaining':account['remaining'],'unsubscribe_hash':unsubscribe_hash,
                'confirmation_hash':fingerprint(opaque_token(self.config['EMAIL_TOKEN_SECRET'],'confirm',message.get('generation') or '',
                    int(datetime.fromisoformat(message['payload']['confirmation_expires']).timestamp()))) if message['kind']=='confirmation' else None})
            if not guard.get('allowed'):continue
            outcome=self.provider.send(payload)
            # A failed acknowledgement must not cause a second HTTP email submission.
            for attempt in range(2):
                try:
                    self.storage('finish',{'id':message['id'],'lease':message['lease'],**outcome})
                    break
                except Exception:
                    if attempt:raise
            processed+=1
            if outcome.get('error')=='provider_429':break
        return {'status':'completed','processed':processed}

    def owner_status(self):
        value=self.storage('status');checked=self.provider.last_check
        remaining=None
        if checked and monotonic()-checked['checked_monotonic']<60:
            remaining=min(checked['remaining'],value['allowance']['remaining_local'])
        return {**value,'setup':{'live_enabled':self.config['EMAIL_DELIVERY_ENABLED'],'missing':self.requirements(),
                'provider_verified':remaining is not None,'owner_verified':bool(checked and checked.get('owner_verified')),
                'remaining':remaining},'worker':self.worker_state}

