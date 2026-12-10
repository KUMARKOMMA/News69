"""Public News History code delivery with an in-process fake email provider."""
import re
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from app import create_app
from services.history_email import HistoryEmail


@pytest.fixture
def code_flow(monkeypatch):
    app = create_app({'TESTING': True, 'NEWS69_SHARED_NEWS': False, 'EMAIL_TOKEN_SECRET': 'fixture only'})
    app.secret_key = 'session fixture'
    svc = Mock()
    svc.requirements.return_value = []
    svc.provider.live_ready.return_value = True
    svc.provider.verify.return_value = {'remaining': 300}
    svc.storage.return_value = {'allowance': {'remaining_local': 300}}
    app.extensions['email_digest'] = svc
    monkeypatch.setattr(app.extensions['news_history'], 'query',
                        lambda filters: {'total': 1, 'as_of': '2026-12-04T02:00:00Z'})
    client = app.test_client()
    intent = client.get('/api/email/history/preview').get_json()

    def request_code(address='reader@example.com'):
        return client.post('/api/email/history/code',
                           json={'confirmation': intent['confirmation'], 'email': address},
                           headers={'X-CSRF-Token': intent['csrf'], 'Origin': app.config['ADMIN_ORIGIN']})

    return SimpleNamespace(app=app, svc=svc, request=request_code, history=app.extensions['history_email'])


@pytest.mark.parametrize('rejected', [{'outcome': 'failed', 'error': 'provider_400'},
                                      {'outcome': 'retry', 'error': 'provider_429', 'retry_after_seconds': 42}])
def test_definite_rejection_releases_daily_slot_browser_and_address(code_flow, rejected):
    flow = code_flow
    flow.svc.provider.send.side_effect = [rejected, {'outcome': 'accepted'}]
    response = flow.request()
    assert response.status_code == 503
    assert 'Check your email for' not in response.get_json()['error']['message']
    if rejected['error'] == 'provider_429':
        assert response.headers['Retry-After'] == '42'
        assert '42 seconds' in response.get_json()['error']['message']
    assert flow.history.codes_requested == 0
    assert flow.history.addresses == flow.history.challenges == {}
    assert flow.request().get_json()['state'] == 'accepted'
    assert flow.history.codes_requested == 1
    assert flow.svc.provider.send.call_count == 2


def test_failure_before_send_refunds_slot(code_flow):
    flow = code_flow
    flow.svc.provider.verify.return_value = {'remaining': 0}
    assert flow.request().status_code == 503
    assert flow.history.codes_requested == 0
    assert flow.history.addresses == flow.history.challenges == {}
    flow.svc.provider.send.assert_not_called()


@pytest.mark.parametrize('result', [{'outcome': 'retry', 'error': 'transport_timeout'},
                                    {'outcome': 'retry', 'error': 'provider_500'},
                                    {'outcome': 'uncertain'}, ConnectionError(), None])
def test_uncertain_acceptance_keeps_original_challenge_without_resending(code_flow, result):
    flow = code_flow
    flow.svc.provider.send.side_effect = [result]
    for attempt in range(2):
        response = flow.request()
        assert response.status_code == 202
        assert response.get_json()['state'] == 'uncertain'
        assert 'If a code arrives' in response.get_json()['message']
    assert flow.history.codes_requested == 1
    assert flow.svc.provider.send.call_count == 1
    assert flow.request('another@example.com').status_code == 429
    challenge = next(iter(flow.history.challenges.values()))
    message = flow.svc.provider.send.call_args.args[0]['htmlContent']
    code = re.search(r'<strong>(\d{6})</strong>', message)[1]
    assert challenge['code'] == flow.history.code_digest(challenge['id'], code)


def test_provider_duplicate_after_process_restart_matches_original_code(code_flow):
    flow = code_flow
    flow.svc.provider.send.side_effect = [{'outcome': 'accepted'}, {'outcome': 'duplicate'}]
    assert flow.request().get_json()['state'] == 'accepted'
    flow.app.extensions['history_email'] = HistoryEmail(flow.app)
    assert flow.request().get_json()['state'] == 'accepted'
    first, retry = [call.args[0] for call in flow.svc.provider.send.call_args_list]
    assert first == retry


def test_concurrent_request_for_same_address_reserves_one_slot(code_flow):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event
    from werkzeug.exceptions import TooManyRequests

    flow = code_flow
    sending, finish = Event(), Event()

    def wait_for_duplicate_check(payload):
        sending.set()
        assert finish.wait(5)
        return {'outcome': 'accepted'}

    def issue(browser):
        with flow.app.app_context():
            return flow.history.request_code({'browser': browser, 'id': browser}, 'reader@example.com')

    flow.svc.provider.send.side_effect = wait_for_duplicate_check
    with ThreadPoolExecutor(max_workers=1) as executor:
        first = executor.submit(issue, 'first')
        try:
            assert sending.wait(5)
            with pytest.raises(TooManyRequests):
                issue('second')
        finally:
            finish.set()
        assert first.result(5) == 'accepted'
    assert flow.history.codes_requested == 1
    assert flow.svc.provider.send.call_count == 1


def test_verification_retries_one_transport_failure():
    from services.email_provider import BrevoProvider, ProviderFailure

    provider = BrevoProvider({})
    provider.request = Mock(side_effect=[ProviderFailure('transport_timeout', retry=True), (200, {})])
    assert provider.verification_get('/account', True) == (200, {})
    assert [call.args for call in provider.request.call_args_list] == [('GET', '/account')] * 2
    provider.request = Mock(side_effect=ProviderFailure('transport_timeout', retry=True))
    with pytest.raises(ProviderFailure):
        provider.verification_get('/senders', True)
    assert provider.request.call_count == 2


@pytest.mark.parametrize('file_format', ['csv', 'pdf'])
def test_verified_reader_receives_one_attachment(code_flow, monkeypatch, file_format):
    from base64 import b64decode
    from time import monotonic, sleep

    flow = code_flow
    story = {'key': 'test', 'headline': 'Test headline', 'source': 'Publisher',
             'published_at': '2026-12-05T00:00:00Z', 'url': 'https://example.com/article'}
    monkeypatch.setattr(flow.app.extensions['news_history'], 'query',
                        lambda filters: {'total': 1, 'items': [story], 'as_of': story['published_at']})
    flow.svc.provider.send.return_value = {'outcome': 'accepted'}
    client = flow.app.test_client()
    preview = client.get('/api/email/history/preview').get_json()
    headers = {'X-CSRF-Token': preview['csrf'], 'Origin': flow.app.config['ADMIN_ORIGIN']}
    body = {'confirmation': preview['confirmation']}
    response = client.post('/api/email/history/code', headers=headers, json={**body, 'email': 'reader@example.com'})
    assert response.status_code == 202
    assert response.get_json()['retry_after'] == 600
    code = re.search(r'<strong>(\d{6})</strong>', flow.svc.provider.send.call_args.args[0]['htmlContent'])[1]
    send = client.post('/api/email/history/send', headers=headers, json={**body, 'code': code, 'format': file_format})
    assert send.status_code == 202
    assert not any('news69_history_email' in cookie for cookie in send.headers.getlist('Set-Cookie'))
    url = '/api/email/history/status/' + send.get_json()['id']
    deadline = monotonic() + 5
    while client.get(url).get_json()['state'] == 'preparing' and monotonic() < deadline:
        sleep(0.01)
    assert client.get(url).get_json()['state'] == 'accepted'
    assert flow.svc.provider.send.call_count == 2
    attachment, = flow.svc.provider.send.call_args.args[0]['attachment']
    assert attachment['name'].endswith('.' + file_format)
    data = b64decode(attachment['content'])
    assert data.startswith(b'%PDF-') if file_format == 'pdf' else b'Test headline' in data


def test_remembered_reader_skips_code_on_repeat_and_can_forget(code_flow, monkeypatch):
    from time import time

    from services.history_email import REMEMBER_COOKIE, REMEMBER_PATH, REMEMBER_SECONDS, remembered_cipher

    flow = code_flow
    story = {'key': 'test', 'headline': 'Test headline', 'source': 'Publisher',
             'published_at': '2026-12-05T00:00:00Z', 'url': 'https://example.com/article'}
    monkeypatch.setattr(flow.app.extensions['news_history'], 'query',
                        lambda filters: {'total': 1, 'items': [story], 'as_of': story['published_at']})
    flow.svc.provider.send.return_value = {'outcome': 'accepted'}
    client = flow.app.test_client()

    def preview_for(browser):
        return browser.get('/api/email/history/preview').get_json()

    def post(browser, path, preview, **body):
        headers = {'X-CSRF-Token': preview['csrf'], 'Origin': flow.app.config['ADMIN_ORIGIN']}
        return browser.post('/api/email/history/' + path, headers=headers,
                            json={'confirmation': preview['confirmation'], **body})

    def wait_for_delivery(browser, job):
        from time import monotonic, sleep

        url = '/api/email/history/status/' + job.get_json()['id']
        deadline = monotonic() + 5
        while monotonic() < deadline:
            if browser.get(url).get_json()['state'] == 'accepted':
                return
            sleep(0.01)
        pytest.fail('Attachment was not accepted by the mock provider')

    first = preview_for(client)
    assert post(client, 'code', first, email='reader@example.com').status_code == 202
    code = re.search(r'<strong>(\d{6})</strong>', flow.svc.provider.send.call_args.args[0]['htmlContent'])[1]
    wrong_code = f'{(int(code) + 1) % 1_000_000:06d}'
    wrong = post(client, 'send', first, code=wrong_code, remember=True)
    assert wrong.status_code == 400
    assert client.get_cookie(REMEMBER_COOKIE, path=REMEMBER_PATH) is None

    verified = post(client, 'send', first, code=code, remember=True)
    assert verified.status_code == 202
    cookie = client.get_cookie(REMEMBER_COOKIE, path=REMEMBER_PATH)
    assert cookie.http_only and cookie.secure and cookie.same_site == 'Strict'
    assert cookie.max_age == REMEMBER_SECONDS
    assert 'reader@example.com' not in cookie.value
    wait_for_delivery(client, verified)

    # Persist just the opt-in cookie through a new browser session and an app worker restart.
    flow.app.extensions['history_email'] = HistoryEmail(flow.app)
    returning = flow.app.test_client()
    returning.set_cookie(REMEMBER_COOKIE, cookie.value, path=REMEMBER_PATH)
    repeat = preview_for(returning)
    assert repeat['recipient'] == 'r•••@example.com'
    assert repeat['remembered']
    assert preview_for(flow.app.test_client())['recipient'] is None
    assert post(returning, 'code', repeat, email='other@example.com').status_code == 400
    exported = post(returning, 'send', repeat, email='other@example.com', format='pdf', remember=True)
    assert exported.status_code == 202
    assert not exported.headers.getlist('Set-Cookie')
    wait_for_delivery(returning, exported)
    assert flow.svc.provider.send.call_count == 3
    assert flow.svc.provider.send.call_args.args[0]['to'] == [{'email': 'reader@example.com'}]

    assert returning.post('/api/email/history/forget').status_code == 403
    assert post(returning, 'forget', repeat).status_code == 200
    assert returning.get_cookie(REMEMBER_COOKIE, path=REMEMBER_PATH) is None
    assert post(returning, 'send', repeat).status_code == 410
    assert preview_for(returning)['recipient'] is None

    with flow.app.app_context():
        expired = remembered_cipher().encrypt_at_time(b'reader@example.com', int(time()) - REMEMBER_SECONDS - 1)
    for invalid in (expired.decode(), 'tampered-token'):
        returning.set_cookie(REMEMBER_COOKIE, invalid, path=REMEMBER_PATH)
        assert preview_for(returning)['recipient'] is None
