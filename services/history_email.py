"""Send a filtered archive as one attachment to the verified owner."""
from base64 import b64encode
from concurrent.futures import ThreadPoolExecutor
import csv
from io import StringIO
import logging
from threading import Lock, Thread
from time import monotonic
from uuid import uuid4

from flask import Blueprint, current_app, jsonify, request, session
from itsdangerous import BadData, URLSafeTimedSerializer
from werkzeug.exceptions import BadRequest, NotFound, ServiceUnavailable, TooManyRequests, Unauthorized

from admin import csrf, owner
from services.email_digest import formatted_time
from services.email_provider import EmailConfigurationError
from services.news import safe_url

history_email = Blueprint('history_email', __name__, url_prefix='/api/email/history')
log = logging.getLogger(__name__)
FILTERS = ('from', 'to', 'source', 'region', 'q', 'as_of')
PAGE_SIZE = 100
MAX_ATTACHMENT = 10_000_000
CONFIRMATION_SECONDS = 600


def service():
    return current_app.extensions['history_email']


def signature():
    return URLSafeTimedSerializer(current_app.secret_key, salt='news69-history-email')


class ArchiveExportError(ValueError):
    pass


def spreadsheet_text(value):
    value = str(value or '')
    # Treat feed-supplied data as literal text in spreadsheet applications.
    if value.startswith(('\t', '\r', '\n')) or value.lstrip().startswith(('=', '+', '-', '@')):
        return "'" + value
    return value


def attachment(query, filters, count):
    result = StringIO(newline='')
    writer = csv.writer(result)
    writer.writerow(('Headline', 'Publisher', 'Published (IST)', 'Article URL'))
    keys = set()
    buffer = StringIO(newline='')
    page_writer = csv.writer(buffer)
    size = len(result.getvalue().encode('utf-8')) + 3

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
                    page_writer.writerow((
                        spreadsheet_text(story.get('headline')),
                        spreadsheet_text(story.get('source')),
                        formatted_time(story.get('published_at'), 'Asia/Kolkata'),
                        spreadsheet_text(url),
                    ))
                data = buffer.getvalue()
                size += len(data.encode('utf-8'))
                if size > MAX_ATTACHMENT:
                    raise ArchiveExportError('This export is too large for one attachment. Narrow the filters.')
                result.write(data)
                buffer.seek(0)
                buffer.truncate()
    return result.getvalue().encode('utf-8-sig')


class HistoryEmail:
    def __init__(self, app):
        self.app = app
        self.lock = Lock()
        self.job = None
        self.next_attempt = 0

    def queue(self, intent):
        with self.lock:
            if self.job and self.job['id'] == intent['id']:
                return self.job.copy()
            if (self.job and self.job['state'] == 'preparing') or monotonic() < self.next_attempt:
                raise TooManyRequests('A News History email was requested recently. Check its status before retrying.')
            self.job = {'id': intent['id'], 'state': 'preparing', 'message': 'Preparing the archive attachment…'}
            job = self.job.copy()
            try:
                Thread(target=self.run, args=(intent,), name='news-history-email', daemon=True).start()
            except RuntimeError:
                self.job = None
                raise ServiceUnavailable('Could not start the email export. Please try again.') from None
            return job

    def status(self, request_id):
        with self.lock:
            if not self.job or self.job['id'] != request_id:
                raise NotFound('Email status is no longer available. Check your inbox before retrying.')
            return self.job.copy()

    def run(self, intent):
        state = 'failed'
        message = 'Could not prepare the news archive. No email was sent.'
        sending = False
        try:
            with self.app.app_context():
                svc = current_app.extensions['email_digest']
                provider = svc.provider
                if not provider.live_ready() or svc.requirements():
                    raise EmailConfigurationError('Live email delivery is unavailable.')
                report = provider.verify(owner_test=True)
                remaining = svc.storage('status')['allowance']['remaining_local']
                if min(remaining, report['remaining']) < 1:
                    raise EmailConfigurationError('There are no email credits available today.')
                if current_app.config['EMAIL_OWNER_EMAIL'] != intent['recipient']:
                    raise EmailConfigurationError('The verified owner address changed. Open a new preview.')
                csv_bytes = attachment(current_app.extensions['news_history'].query, intent['filters'], intent['count'])
                count = intent['count']
                payload = {
                    'sender': {'name': current_app.config['BREVO_SENDER_NAME'],
                               'email': current_app.config['BREVO_SENDER_EMAIL']},
                    'to': [{'email': intent['recipient']}],
                    'subject': 'News69 · News History',
                    'htmlContent': f'<p>Your News History export contains {count:,} headlines.</p>'
                                   '<p>Open the CSV attachment to see the headlines and original article URLs.</p>',
                    'attachment': [{'name': 'News69-News-History.csv',
                                    'content': b64encode(csv_bytes).decode('ascii')}],
                    'headers': {'idempotencyKey': intent['id']},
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


@history_email.get('/preview')
def preview():
    owner()
    svc = current_app.extensions['email_digest']
    if not svc.provider.live_ready() or svc.requirements():
        raise ServiceUnavailable('Live email delivery is unavailable.')
    filters = {key: request.args[key] for key in FILTERS if request.args.get(key)}
    if any(len(value) > 150 for value in filters.values()):
        raise BadRequest('Archive filter is too long.')
    archive = current_app.extensions['news_history'].query({**filters, 'limit': 1, 'offset': 0})
    count = archive.get('total')
    if type(count) is not int or count < 1 or not archive.get('as_of'):
        raise BadRequest('No headlines match these filters.')
    filters['as_of'] = archive['as_of']
    recipient = current_app.config['EMAIL_OWNER_EMAIL']
    intent = {'sid': session['sid'], 'id': str(uuid4()), 'recipient': recipient,
              'filters': filters, 'count': count}
    return jsonify(recipient=recipient, count=count, confirmation=signature().dumps(intent))


@history_email.post('/send')
def send():
    csrf()
    request.max_content_length = 8192
    data = request.get_json(silent=True)
    token = data.get('confirmation') if isinstance(data, dict) else None
    if not isinstance(token, str):
        raise BadRequest('Open an email preview before sending.')
    try:
        intent = signature().loads(token, max_age=CONFIRMATION_SECONDS)
    except BadData:
        raise BadRequest('This preview expired. Open a new preview.') from None
    if intent['sid'] != session['sid']:
        raise Unauthorized('This preview belongs to another session.')
    return jsonify(service().queue(intent)), 202


@history_email.get('/status/<uuid:request_id>')
def status(request_id):
    owner()
    return jsonify(service().status(str(request_id)))


def owner_email_csrf():
    if not session.get('sid'):
        return None
    svc = current_app.extensions['email_digest']
    if not svc.provider.live_ready() or svc.requirements():
        return None
    try:
        owner()
    except Unauthorized:
        return None
    return session.get('csrf')


def install_history_email(app):
    app.extensions['history_email'] = HistoryEmail(app)
    app.register_blueprint(history_email)
