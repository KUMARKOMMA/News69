"""Brevo HTTPS only; a hard deployment gate prevents development email sends."""
import json
import logging
from time import monotonic
from services.http import BoundedSession

log = logging.getLogger(__name__)
BASE = 'https://api.brevo.com/v3'


class EmailConfigurationError(RuntimeError):
    pass


class ProviderFailure(RuntimeError):
    def __init__(self, code, retry=False):
        super().__init__(code)
        self.code, self.retry = code, retry


class BrevoProvider:
    def __init__(self, config):
        self.config = config
        self.last_check = None
        self.sender_cache = None

    def missing(self):
        keys = ('BREVO_API_KEY', 'BREVO_SENDER_EMAIL', 'EMAIL_OWNER_EMAIL', 'EMAIL_POSTAL_ADDRESS',
                'EMAIL_TOKEN_SECRET', 'EMAIL_TASK_SECRET', 'EMAIL_WEBHOOK_SECRET')
        return [key for key in keys if not self.config.get(key)]

    def live_ready(self):
        return self.config.get('EMAIL_DELIVERY_ENABLED') is True and not self.missing()

    def request(self, method, path, payload=None):
        if not self.config.get('BREVO_API_KEY'):
            raise EmailConfigurationError('Brevo API key is not configured')
        try:
            with BoundedSession(8) as transport:
                response = transport.request(method, BASE + path, allow_redirects=False,
                    headers={'api-key': self.config['BREVO_API_KEY'], 'Accept':'application/json',
                             'Content-Type':'application/json'}, **({'json':payload} if payload is not None else {}))
            try:
                data = json.loads(response.content)
            except (ValueError, TypeError):
                data = {}
            if not isinstance(data,dict):data={}
            if response.status_code>=400:
                log.warning('Brevo HTTPS request returned HTTP %s (%s)',response.status_code,method)
            if response.status_code==429:
                try:data['_retry_after_seconds']=min(86400,max(1,int(response.headers.get('Retry-After','60'))))
                except (ValueError,TypeError):data['_retry_after_seconds']=60
            return response.status_code, data
        except Exception:
            # Never log the payload, addresses, authentication, URLs containing tokens or provider bodies.
            log.warning('Brevo HTTPS request failed (%s)', method)
            raise ProviderFailure('transport_timeout', retry=True) from None

    def verification_get(self, path, retry_transport):
        try:
            return self.request('GET', path)
        except ProviderFailure as error:
            if not retry_transport or not error.retry:
                raise
        return self.request('GET', path)

    def verify(self, *, owner_test=False, fresh=True, retry_transport=False):
        if self.missing():
            raise EmailConfigurationError('Email setup is incomplete')
        try:
            status, account = self.verification_get('/account', retry_transport)
        except ProviderFailure:
            raise EmailConfigurationError('Brevo is temporarily unavailable') from None
        if status != 200:
            raise EmailConfigurationError('Could not verify the Brevo free account')
        plans = account.get('plan', [])
        if not isinstance(plans,list) or any(not isinstance(p,dict) for p in plans):
            raise EmailConfigurationError('Brevo plan metadata could not be verified')
        free = [p for p in plans if p.get('type')=='free' and p.get('creditsType')=='sendLimit']
        if not free or any(p.get('type') in ('subscription','payAsYouGo','reseller') for p in plans) or account.get('enterprise'):
            raise EmailConfigurationError('Only the Brevo free plan is enabled by this integration')
        credits = free[0].get('credits')
        if type(credits) is not int or credits < 0 or (account.get('relay') or {}).get('enabled') is not True:
            raise EmailConfigurationError('Transactional sending or its allowance is not verified')
        if not self.sender_cache or monotonic() - self.sender_cache[0] > 60:
            try:
                status, data = self.verification_get('/senders', retry_transport)
            except ProviderFailure:
                raise EmailConfigurationError('Brevo sender verification is temporarily unavailable') from None
            if status != 200:
                raise EmailConfigurationError('Could not verify the email sender')
            self.sender_cache = (monotonic(), {s.get('email','').casefold() for s in data.get('senders',[]) if s.get('active') is True})
        active = self.sender_cache[1]
        if self.config['BREVO_SENDER_EMAIL'].casefold() not in active:
            raise EmailConfigurationError('The configured sender must be verified in Brevo')
        owner_verified = self.config['EMAIL_OWNER_EMAIL'].casefold() in active
        if owner_test and not owner_verified:
            raise EmailConfigurationError('The owner test address must also be verified as a Brevo sender')
        self.last_check = {'remaining': min(300, credits), 'owner_verified':owner_verified, 'sender_verified':True,
                           'plan':'free', 'checked_monotonic':monotonic()}
        return self.last_check

    def send(self, payload):
        if not self.live_ready():
            raise EmailConfigurationError('Live email delivery has not been enabled')
        try:
            status, data = self.request('POST','/smtp/email',payload)
        except ProviderFailure as error:
            return {'outcome':'retry','error':error.code}
        if 200 <= status < 300 and isinstance(data.get('messageId'),str) and data['messageId']:
            return {'outcome':'accepted','provider_id':data['messageId']}
        if data.get('code')=='duplicate_parameter':
            return {'outcome':'duplicate','error':'provider_idempotency_duplicate'}
        if status==429 or status>=500:
            return {'outcome':'retry','error':'provider_'+str(status),'retry_after_seconds':data.get('_retry_after_seconds',60)}
        if 200 <= status < 300:
            return {'outcome':'uncertain','error':'provider_missing_message_id'}
        return {'outcome':'failed','error':'provider_'+str(status)}
