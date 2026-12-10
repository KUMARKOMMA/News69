"""Send a filtered archive as one attachment to a verified recipient."""
from base64 import b64encode, urlsafe_b64encode
from concurrent.futures import ThreadPoolExecutor
import csv
from datetime import datetime, timezone
from hashlib import sha256
import hmac
from io import StringIO
import logging
import secrets
from threading import Lock, Thread
from time import monotonic
from uuid import NAMESPACE_URL, uuid4, uuid5

from cryptography.fernet import Fernet, InvalidToken
from flask import Blueprint, current_app, jsonify, request, session
from itsdangerous import BadData, SignatureExpired, URLSafeTimedSerializer
from werkzeug.exceptions import BadRequest, Forbidden, Gone, NotFound, ServiceUnavailable, TooManyRequests, Unauthorized

from admin import origin, owner
from services.email_digest import email_address, fingerprint, formatted_time
from services.email_provider import EmailConfigurationError
from services.history_pdf import build_pdf
from services.news import safe_url

history_email = Blueprint('history_email', __name__, url_prefix='/api/email/history')
log = logging.getLogger(__name__)
FILTERS = ('from', 'to', 'source', 'region', 'q', 'as_of')
PAGE_SIZE = 100
MAX_ATTACHMENT = 10_000_000
ATTACHMENT_FORMATS = ("csv", "pdf")
CONFIRMATION_SECONDS = 600
PUBLIC_CODES_PER_DAY = 30
MINIMUM_DIGEST_RESERVE = 20
MAX_CODE_ATTEMPTS = 5
REMEMBER_SECONDS = 30 * 24 * 60 * 60
REMEMBER_COOKIE = '__Secure-news69_history_email'
REMEMBER_PATH = '/api/email/history'
COOKIE_OPTIONS = {'path': REMEMBER_PATH, 'secure': True, 'httponly': True, 'samesite': 'Strict'}


def service():
    return current_app.extensions['history_email']


def signature():
    return URLSafeTimedSerializer(current_app.secret_key, salt='news69-history-email')


def remembered_cipher():
    secret = current_app.config['EMAIL_TOKEN_SECRET'].encode()
    key = hmac.digest(secret, b'news69-history-remembered-email-v1', 'sha256')
    return Fernet(urlsafe_b64encode(key))


def remembered_email():
    token = request.cookies.get(REMEMBER_COOKIE)
    if token:
        try:
            address = remembered_cipher().decrypt(token.encode(), ttl=REMEMBER_SECONDS)
        except InvalidToken:
            return None, None
        return address.decode(), sha256(token.encode()).hexdigest()
    return None, None


def masked_email(address):
    local, domain = address.rsplit('@', 1)
    return (local[:1] if len(local) > 1 else '') + '•••@' + domain


class ArchiveExportError(ValueError):
    pass


def spreadsheet_text(value):
    value = str(value or '')
    # Treat feed-supplied data as literal text in spreadsheet applications.
    if value.startswith(('\t', '\r', '\n')) or value.lstrip().startswith(('=', '+', '-', '@')):
        return "'" + value
    return value


def archive_rows(query, filters, count):
    keys = set()

    def read(offset):
        return query({**filters, 'limit': PAGE_SIZE, 'offset': offset})

    with ThreadPoolExecutor(max_workers=4) as pool:
        for offset in range(0, count, 4 * PAGE_SIZE):
            offsets = range(offset, min(count, offset + 4 * PAGE_SIZE), PAGE_SIZE)
            for page_offset, page in zip(offsets, pool.map(read, offsets)):
                if page.get('total') != count or len(page['items']) != min(PAGE_SIZE, count - page_offset):
                    raise ArchiveExportError('The archive changed. Open a new preview to try again.')
                for story in page['items']:
                    key = story.get('key') or story.get('id')
                    url = safe_url(story.get('url'))
                    if not key or key in keys or not url:
                        raise ArchiveExportError('The archive returned an incomplete result. No email was sent.')
                    keys.add(key)
                    yield (
                        str(story.get('headline') or ''),
                        str(story.get('source') or ''),
                        formatted_time(story.get('published_at'), 'Asia/Kolkata'),
                        url,
                    )


def attachment(query, filters, count, file_format):
    rows = archive_rows(query, filters, count)
    too_large = 'This export is too large for one attachment. Narrow the filters.'
    if file_format == 'pdf':
        data = build_pdf(rows, count)
        if len(data) > MAX_ATTACHMENT:
            raise ArchiveExportError(too_large)
        return data

    result = StringIO(newline='')
    writer = csv.writer(result)
    size = writer.writerow(('Headline', 'Publisher', 'Published (IST)', 'Article URL')) + 3
    for row in rows:
        offset = result.tell()
        writer.writerow(tuple(spreadsheet_text(value) for value in row))
        end = result.tell()
        result.seek(offset)
        size += len(result.read(end - offset).encode('utf-8'))
        if size > MAX_ATTACHMENT:
            raise ArchiveExportError(too_large)
    return result.getvalue().encode('utf-8-sig')


class HistoryEmail:
    def __init__(self, app):
        self.app = app
        self.lock = Lock()
        self.job = None
        self.next_attempt = 0
        self.job_browser = None
        self.challenges = {}
        self.addresses = {}
        self.code_day = None
        self.codes_requested = 0

    def code_digest(self, key, code):
        secret = self.app.config['EMAIL_TOKEN_SECRET'].encode()
        return hmac.digest(secret, (key + ':' + code).encode(), 'sha256')

    def request_code(self, intent, address):
        now = monotonic()
        day = datetime.now(timezone.utc).date()
        browser = intent['browser']
        key = intent['id']
        address_key = fingerprint(address)
        # A retry of the same signed intent must generate the same code, even
        # if the process restarted after the provider accepted the first send.
        seed = self.code_digest(key, 'recipient:' + address_key)
        code = f'{int.from_bytes(seed[:8], "big") % 1_000_000:06d}'
        expires = now + CONFIRMATION_SECONDS

        with self.lock:
            self.challenges = {k: v for k, v in self.challenges.items() if v['expires'] > now}
            self.addresses = {k: v for k, v in self.addresses.items() if v > now}
            if self.code_day != day:
                self.code_day, self.codes_requested = day, 0
            previous = self.challenges.get(browser)
            if previous and previous['id'] == key and previous['recipient'] == address:
                if previous['state'] == 'sending':
                    raise ServiceUnavailable('The verification request is in progress. Try again shortly.')
                return previous['state']
            if self.codes_requested >= PUBLIC_CODES_PER_DAY:
                raise TooManyRequests('The public verification allowance is used up for today.')
            if browser in self.challenges or address_key in self.addresses:
                raise TooManyRequests('A verification code was requested recently. Check the inbox or try again in 10 minutes.')
            self.codes_requested += 1
            self.addresses[address_key] = expires
            challenge = {
                'id': key, 'recipient': address, 'expires': expires,
                'code': self.code_digest(key, code), 'attempts': 0, 'state': 'sending',
            }
            self.challenges[browser] = challenge

        state = None
        try:
            svc = email_service()
            verify_allowance(svc, public=True, credits=2)
            payload = {
                'sender': sender(),
                'to': [{'email': address}],
                'subject': 'News69 · Your email verification code',
                'htmlContent': f'<p>Your News69 verification code is <strong>{code}</strong>.</p>'
                               '<p>Enter it in News History to send the archive to this address. The code expires in 10 minutes.</p>'
                               '<p>If you did not request it, you can ignore this email.</p>',
                'headers': {'idempotencyKey': str(uuid5(NAMESPACE_URL, f'news69-code:{key}:{address_key}'))},
            }
            try:
                response = svc.provider.send(payload)
            except EmailConfigurationError:
                raise
            except Exception:
                # The request may have reached the provider before the connection failed.
                log.warning('Verification email acceptance could not be confirmed')
                response = {}
            if not isinstance(response, dict):
                response = {}
            if response.get('error') == 'provider_429':
                delay = response.get('retry_after_seconds') or 60
                raise ServiceUnavailable(f'The email service is busy. Try again in {delay} seconds.', retry_after=delay)
            if response.get('outcome') == 'failed':
                raise ServiceUnavailable('The email service rejected the request. Check the address and try again.')
            state = 'accepted' if response.get('outcome') in ('accepted', 'duplicate') else 'uncertain'
            return state
        except EmailConfigurationError as error:
            raise ServiceUnavailable(str(error)) from None
        finally:
            with self.lock:
                if state:
                    challenge['state'] = state
                else:
                    if self.challenges.get(browser) is challenge:
                        self.challenges.pop(browser)
                    if self.addresses.get(address_key) == expires:
                        self.addresses.pop(address_key)
                    if self.code_day == day:
                        self.codes_requested -= 1

    def queue(self, intent, code):
        browser = intent['browser']
        request_id = intent['id']
        verified_address = None
        with self.lock:
            if self.job and self.job['id'] == request_id and self.job_browser == browser:
                return self.job.copy(), None
            if (self.job and self.job['state'] == 'preparing') or monotonic() < self.next_attempt:
                raise TooManyRequests('An archive email is being processed or was just requested. Try again shortly.')
            if not intent['recipient']:
                challenge = self.challenges.get(browser)
                if not challenge or challenge['id'] != request_id or monotonic() >= challenge['expires']:
                    raise Gone('The verification code has expired. Open a new preview.')
                if challenge['attempts'] >= MAX_CODE_ATTEMPTS:
                    raise TooManyRequests('Too many incorrect codes. Wait for the code to expire before trying again.')
                if not hmac.compare_digest(challenge['code'], self.code_digest(request_id, code)):
                    challenge['attempts'] += 1
                    raise BadRequest('That verification code is incorrect.')
                verified_address = challenge['recipient']
                intent = {**intent, 'recipient': verified_address}
            self.job = {'id': request_id, 'state': 'preparing', 'message': 'Preparing the archive attachment…'}
            self.job_browser = browser
            job = self.job.copy()
            try:
                Thread(target=self.run, args=(intent,), name='news-history-email', daemon=True).start()
            except RuntimeError:
                self.job = self.job_browser = None
                raise ServiceUnavailable('Could not start the email export. Please try again.') from None
            if verified_address:
                self.challenges.pop(browser)
            return job, verified_address

    def status(self, request_id, browser):
        with self.lock:
            if not self.job or self.job['id'] != request_id or self.job_browser != browser:
                raise NotFound('Email status is no longer available. Check your inbox before retrying.')
            return self.job.copy()

    def run(self, intent):
        state = 'failed'
        message = 'Could not prepare the news archive. No email was sent.'
        sending = False
        try:
            with self.app.app_context():
                svc = email_service()
                provider = svc.provider
                verify_allowance(svc, public=not intent['owner'])
                if intent['owner'] and current_app.config['EMAIL_OWNER_EMAIL'] != intent['recipient']:
                    raise EmailConfigurationError('The verified owner address changed. Open a new preview.')
                count = intent['count']
                file_format = intent['format']
                archive_bytes = attachment(current_app.extensions['news_history'].query, intent['filters'], count, file_format)
                payload = {
                    'sender': sender(),
                    'to': [{'email': intent['recipient']}],
                    'subject': 'News69 · News History',
                    'htmlContent': f'<p>Your News History export contains {count:,} headlines.</p>'
                                   f'<p>Open the {file_format.upper()} attachment to see the headlines and original article links.</p>',
                    'attachment': [{'name': f'News69-News-History.{file_format}',
                                    'content': b64encode(archive_bytes).decode('ascii')}],
                    'headers': {'idempotencyKey': str(uuid5(NAMESPACE_URL, 'news69-history:' + intent['id']))},
                }
                sending = True
                state, message = 'uncertain', 'Email acceptance could not be confirmed. Check your inbox before retrying.'
                outcome = provider.send(payload)['outcome']
                if outcome in ('accepted', 'duplicate'):
                    state, message = 'accepted', 'Brevo accepted the email. Inbox delivery has not been confirmed.'
                elif outcome == 'failed':
                    state, message = 'failed', 'Brevo rejected the email. No successful send was reported.'
        except EmailConfigurationError as error:
            message = str(error)
        except ArchiveExportError as error:
            message = str(error)
        except Exception:
            log.warning('News History email failed during %s', 'sending' if sending else 'preparation', exc_info=False)
        finally:
            with self.lock:
                self.job.update(state=state, message=message)
                self.next_attempt = monotonic() + (900 if state == 'uncertain' else 60)


def email_service():
    svc = current_app.extensions['email_digest']
    if not svc.provider.live_ready() or svc.requirements():
        raise EmailConfigurationError('Live email delivery is unavailable.')
    return svc


def sender():
    return {'name': current_app.config['BREVO_SENDER_NAME'], 'email': current_app.config['BREVO_SENDER_EMAIL']}


def verify_allowance(svc, *, public, credits=1):
    report = svc.provider.verify(owner_test=not public, retry_transport=True)
    remaining = min(svc.storage('status')['allowance']['remaining_local'], report['remaining'])
    if remaining < credits + (MINIMUM_DIGEST_RESERVE if public else 0):
        raise EmailConfigurationError('News History email is temporarily out of sending allowance.')


def require_browser():
    origin()
    browser = session.get('history_email_browser')
    if not browser or not hmac.compare_digest(browser, request.headers.get('X-CSRF-Token', '')):
        raise Forbidden('Open a new email preview.')
    return browser


def read_intent():
    browser = require_browser()
    request.max_content_length = 8192
    data = request.get_json(silent=True)
    token = data.get('confirmation') if isinstance(data, dict) else None
    if not isinstance(token, str):
        raise BadRequest('Open an email preview before sending.')
    try:
        intent = signature().loads(token, max_age=CONFIRMATION_SECONDS)
    except SignatureExpired:
        raise Gone('This preview expired. Open a new preview.') from None
    except BadData:
        raise BadRequest('Open a valid email preview.') from None
    if intent['browser'] != browser:
        raise Unauthorized('This preview belongs to another browser session.')
    if intent['owner']:
        owner()
        if intent['sid'] != session['sid']:
            raise Unauthorized('Open a new preview after signing in.')
    return intent, data


@history_email.get('/preview')
def preview():
    if request.method != 'GET':
        return ''
    try:
        email_service()
    except EmailConfigurationError as error:
        raise ServiceUnavailable(str(error)) from None
    filters = {key: request.args[key] for key in FILTERS if request.args.get(key)}
    if any(len(value) > 150 for value in filters.values()):
        raise BadRequest('Archive filter is too long.')
    archive = current_app.extensions['news_history'].query({**filters, 'limit': 1, 'offset': 0})
    count = archive.get('total')
    if type(count) is not int or count < 1 or not archive.get('as_of'):
        raise BadRequest('No headlines match these filters.')
    filters['as_of'] = archive['as_of']
    signed_in = bool(session.get('sid'))
    if signed_in:
        try:
            owner()
        except Unauthorized:
            signed_in = False
    recipient = current_app.config['EMAIL_OWNER_EMAIL'] if signed_in else None
    browser = session.setdefault('history_email_browser', secrets.token_urlsafe(32))
    saved_address, saved_token = (None, None) if signed_in else remembered_email()
    intent = {'sid': session.get('sid'), 'browser': browser, 'owner': signed_in, 'id': str(uuid4()),
              'recipient': recipient, 'filters': filters, 'count': count, 'remembered': saved_token}
    return jsonify(recipient=recipient or (masked_email(saved_address) if saved_address else None),
                   remembered=bool(saved_address), count=count, csrf=browser,
                   confirmation=signature().dumps(intent))


@history_email.post('/code')
def public_code():
    intent, data = read_intent()
    if intent['owner'] or intent.get('remembered'):
        raise BadRequest('This preview already has a verified email address.')
    try:
        address = email_address(data.get('email', '').strip() if isinstance(data.get('email'), str) else '')
    except ValueError as error:
        raise BadRequest(str(error)) from None
    state = service().request_code(intent, address)
    message = ('Check your email for a six-digit verification code.' if state == 'accepted' else
               'The email service could not confirm acceptance. If a code arrives, enter it here. '
               'Otherwise, open a new preview in 10 minutes.')
    return jsonify(state=state, message=message, retry_after=CONFIRMATION_SECONDS), 202


@history_email.post('/send')
def send():
    intent, data = read_intent()
    if intent.get('remembered'):
        address, token = remembered_email()
        if token != intent['remembered']:
            raise Gone('The saved verification is no longer available. Open a new preview.')
        intent['recipient'] = address
    code = data.get('code', '')
    if not intent['recipient'] and (not isinstance(code, str) or len(code) != 6 or not code.isascii() or not code.isdecimal()):
        raise BadRequest('Enter the six-digit code from your email.')
    file_format = data.get('format', 'csv')
    if file_format not in ATTACHMENT_FORMATS:
        raise BadRequest('Choose CSV or PDF.')
    job, verified_address = service().queue({**intent, 'format': file_format}, code)
    response = jsonify(job)
    if verified_address and data.get('remember') is True:
        token = remembered_cipher().encrypt(verified_address.encode()).decode()
        response.set_cookie(REMEMBER_COOKIE, token, max_age=REMEMBER_SECONDS, **COOKIE_OPTIONS)
    return response, 202


@history_email.post('/forget')
def forget():
    require_browser()
    response = jsonify(remembered=False)
    response.delete_cookie(REMEMBER_COOKIE, **COOKIE_OPTIONS)
    return response


@history_email.get('/status/<uuid:request_id>')
def status(request_id):
    return jsonify(service().status(str(request_id), session.get('history_email_browser')))


def install_history_email(app):
    app.extensions['history_email'] = HistoryEmail(app)
    app.register_blueprint(history_email)
