"""Run from the repository root with PYTHONPATH=. and Playwright + Chromium installed.

All browser requests stay inside the Flask test client or a local stub.
The test uses synthetic stories and never needs credentials or a live server.
"""
from datetime import datetime, timedelta, timezone
from shutil import which
from os import getenv
from urllib.parse import urlsplit, parse_qs

from playwright.sync_api import expect as verify, sync_playwright
from app import create_app


ORIGIN = 'http://127.0.0.1:8080/'
BASE_TIME = datetime.now(timezone.utc) - timedelta(hours=2)
APP = create_app({'TESTING': True, 'NEWS69_SHARED_NEWS': False, 'NEWS69_CLOUDFLARE_ADMIN': False,
                  'NEWS69_D1_SETTINGS_TOKEN': '', 'NEWS69_ADMIN_BRIDGE_SECRET': '',
                  'GEMINI_ENABLED': False, 'ARTICLE_AI_ENABLED': False})
CLIENT = APP.test_client()


def story(n):
    return {'id': str(n), 'region': 'India', 'source_id': 'cnbc', 'source': 'CNBC Markets',
            'headline': f'Bank earnings {n}', 'url': f'https://example.test/{n}',
            'published_at': BASE_TIME.isoformat(), 'summary_kind': 'publisher_excerpt',
            'summary': 'A saved market report with the latest results and details from the publisher.',
            '_duplicate_group': str(n)}


def seed(first=1, last=458, version=0):
    rows = [story(i) for i in range(first, last + 1)]
    rows.append(dict(rows[1], id='duplicate', source_id='reuters', source='Reuters', url='https://example.test/copy'))
    stamp = BASE_TIME + timedelta(minutes=version)
    sources = [
        {'id': 'cnbc', 'name': 'CNBC', 'status': 'ok', 'delivery': 'direct', 'last_success_at': stamp.isoformat()},
        {'id': 'reuters', 'name': 'Reuters', 'status': 'unavailable', 'count': 1, 'failure_reason': 'HTTP_503',
         'delivery': 'google_news', 'last_success_at': BASE_TIME.isoformat()},
        {'id': 'moneycontrol', 'name': 'Moneycontrol', 'status': 'ok', 'primary_failure': 'NoRecentEntries',
         'delivery': 'google_news', 'last_success_at': stamp.isoformat()},
    ]
    rows[-1].update(stale=True, date_status='missing', published_at=None, collected_at=BASE_TIME.isoformat())
    APP.extensions['market_cache'].set('news', {'items': rows, 'sources': sources, 'updated_at': stamp.isoformat(),
                                               'status': 'ok'}, 300)


def check(browser, width):
    seed()
    mobile = width < 600
    page = browser.new_page(viewport={'width': width, 'height': 820}, is_mobile=mobile, has_touch=mobile,
                            reduced_motion='reduce', service_workers='block')
    page.set_default_timeout(5500)
    errors, calls = [], []
    fail_next_batch = False
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.add_init_script("Object.defineProperty(navigator,'share',{value: async data=>window.testShare=data.url})")

    def route(request):
        nonlocal fail_next_batch
        url = urlsplit(request.request.url)
        if url.hostname != '127.0.0.1':
            return request.abort()
        args = parse_qs(url.query)
        if url.path == '/api/news':
            calls.append(args)
            if fail_next_batch and 'offset' in args:
                fail_next_batch = False
                return request.fulfill(status=503, json={'status':'unavailable'})
            assert int(args['limit'][0]) <= 196
        elif url.path == '/api/news/history':
            items = [story('archive')] if args.get('story') == ['archive'] else []
            return request.fulfill(json={'items': items, 'total': len(items)})
        elif url.path.startswith('/api/') and url.path != '/api/news/version':
            return request.fulfill(json={'status': 'ok', 'datasets': {}})
        response = CLIENT.get(url.path, query_string=url.query, base_url=ORIGIN)
        return request.fulfill(status=response.status_code, body=response.get_data(), headers={
            k: v for k, v in response.headers if k.lower() in ('content-type', 'content-security-policy')
        })

    page.route('**/*', route)

    def click(selector):
        control = page.locator(selector)
        if mobile:
            control.tap()
        else:
            control.click()

    def expect(number, first=None):
        verify(page.locator('#news-page-label')).to_contain_text(f'Page {number} of ')
        if first is not None:
            verify(page.locator('#news-list .news-card').first).to_have_attribute('data-article-id', str(first))

    def open_story(item, number, suffix=''):
        page.goto(ORIGIN + '#story=' + str(item) + suffix)
        page.wait_for_selector('#story-' + str(item) + '.shared-story-highlight')
        expect(number)

    try:
        # A backup can be older than several pages of cached originals.
        snapshot = APP.extensions['market_cache'].get('news', allow_stale=True)
        snapshot['sources'][1]['backup'] = {'active': True, 'name': 'European Central Bank', 'count': 1}
        snapshot['items'] = [dict(story(i), source_id='reuters', source='Reuters') for i in range(1, 65)]
        snapshot['items'][60].update(backup_for='reuters', source='European Central Bank (backup)')
        APP.extensions['market_cache'].set('news', snapshot, 300)
        page.goto(ORIGIN)
        expect(1, 1)
        verify(page.locator('#feed-backups')).to_have_count(0)
        verify(page.locator('.page-heading .eyebrow')).to_be_hidden()
        verify(page.locator('.page-heading .subtitle')).to_be_hidden()
        verify(page.locator('#source-directory')).not_to_contain_text('Backup active')
        verify(page.locator('#source-directory')).not_to_contain_text('HTTP 503')
        open_story(61, 9, '&source=reuters')
        verify(page.locator('#story-61')).to_contain_text('European Central Bank')
        verify(page.locator('#selected-feed-status')).not_to_contain_text('Backup active')
        page.goto('about:blank')

        # A full page of insertions must not carry a focused reader off page one.
        seed(11, 458)
        page.goto(ORIGIN)
        expect(1, 11)
        page.locator('#story-17 h3 a').focus()
        seed(2, 458, 1)
        page.evaluate('checkNewsVersion()')
        expect(1, 2)
        verify(page.locator('#news-latest')).to_be_hidden()
        click('#news-next')
        expect(2, 9)
        verify(page.locator('#news-latest')).to_be_hidden()
        seed(1, 458, 2)
        page.evaluate('checkNewsVersion()')
        expect(2, 8)
        verify(page.locator('#story-9')).to_be_visible()
        verify(page.locator('#news-latest')).to_be_visible()
        click('#news-latest')
        expect(1, 1)
        verify(page.locator('#news-latest')).to_be_hidden()
        print(width, 'clean homepage, direct page-one updates and page-two tag passed')

        page.goto('about:blank')
        seed()
        page.goto(ORIGIN)
        expect(1, 1)
        assert not page.locator('#news-notice').text_content()
        click('.source-panel:has(#source-list) summary')
        verify(page.locator('#source-list')).to_be_visible()
        for text in ('Direct RSS', 'Last success', 'Via Google News', 'Direct feed had no recent entries', 'Cached headlines', 'HTTP 503'):
            verify(page.locator('#source-list')).to_contain_text(text)
        assert page.locator('#source-list').evaluate('list => list.scrollWidth <= list.clientWidth + 1')
        for item, number in [(1, 1), (196, 28), (197, 29), (422, 61), (458, 66)]:
            page.goto('about:blank')
            open_story(item, number)
            assert page.locator('#news-previous').is_disabled() == (number == 1)
            assert page.locator('#news-next').is_disabled() == (number == 66)
            step = -1 if number == 66 else 1
            click('#news-previous' if step == -1 else '#news-next')
            expect(number + step, (number + step - 1) * 7 + 1)
            assert '#' not in page.url
            click('#news-next' if step == -1 else '#news-previous')
            expect(number, (number - 1) * 7 + 1)
        print(width, 'shared links, Next, Previous and last page passed')
        page.goto(ORIGIN + '#story=archive')
        page.wait_for_selector('#news-story-status a')
        assert page.locator('#news-story-status a').get_attribute('href') == 'https://example.test/archive'
        page.goto(ORIGIN + '#story=expired')
        verify(page.locator('#news-story-status')).to_contain_text('expired')
        open_story('duplicate', 1)
        assert page.locator('#clean-source').input_value() == 'reuters'
        verify(page.locator('#story-duplicate')).to_contain_text('Publication date unavailable')
        verify(page.locator('#story-duplicate')).to_contain_text('Collected')
        verify(page.locator('#story-duplicate')).to_contain_text('Cached')
        verify(page.locator('#selected-feed-status')).to_contain_text('Last success')
        page.goto(ORIGIN)
        open_story(422, 61, '&source=cnbc&sector=Banking&region=India')
        click('#story-422 .news-share-button')
        assert page.evaluate('window.testShare').endswith('#story=422&source=cnbc&sector=Banking&region=India')
        seed(0, 458, 1)
        page.evaluate('checkNewsVersion()')
        expect(61, 420)
        page.wait_for_selector('#news-latest')
        verify(page.locator('#story-422.shared-story-highlight')).to_have_count(1)
        assert [page.locator('#clean-' + key).input_value() for key in ('source','sector','region')] == ['cnbc','Banking','India']
        click('#news-latest')
        expect(1, 0)
        assert page.locator('#news-latest').is_hidden()
        print(width, 'archive, expired links, publisher fallback, sharing, filters and new headlines passed')
        # Trigger the same version check used by the real automatic timer.
        with page.expect_response(lambda r: '/api/news?' in r.url and 'q=earnings' in r.url):
            page.locator('#search').fill('earnings')
        page.evaluate('state.requests.news?.promise')
        for version, number in enumerate((28, 29, 61), 2):
            page.evaluate('(n) => goToNewsPage(n)', number)
            start = (number - 1) * 7
            expect(number, start - version + 2)
            page.locator('#news-list .news-card').first.scroll_into_view_if_needed()
            seed(1 - version, 458, version)
            page.evaluate('checkNewsVersion()')
            expect(number, start + 1 - version)
            assert page.locator('#search').input_value() == 'earnings'
            assert calls[-1]['q'] == ['earnings']
            assert [calls[-1][k][0] for k in ('source', 'region', 'sector')] == ['cnbc','India','Banking']
        seed(1, 203, 5)
        page.evaluate('checkNewsVersion()')
        expect(29, 197)
        verify(page.locator('#news-story-status')).to_contain_text('closest available page')
        assert page.locator('#news-next').is_disabled()
        print(width, 'automatic refresh on pages 28, 29 and 61 and missing article passed')
        # Cross a batch boundary while the backend changes. No page-one reset.
        seed(1, 458, 6)
        page.evaluate('checkNewsVersion()')
        page.evaluate('goToNewsPage(28)')
        expect(28, 190)
        # Force a fresh first batch with no cached second batch.
        seed(1, 458, 7)
        page.evaluate('checkNewsVersion()')
        seed(0, 458, 8)
        click('#news-next')
        expect(29, 196)
        verify(page.locator('#news-list .news-card').first).to_be_in_viewport()
        click('#news-previous')
        expect(28, 189)
        print(width, 'changed version during Next, then Previous passed')
        # An interrupted second batch must leave the old story on screen.
        seed(1, 458, 9)
        page.goto('about:blank')
        open_story(422, 61)
        seed(-6, 458, 10)
        fail_next_batch = True
        page.evaluate('checkNewsVersion()')
        expect(61, 421)
        verify(page.locator('#news-notice')).to_contain_text('could not refresh')
        page.evaluate('checkNewsVersion()')
        expect(62, 421)
        verify(page.locator('#story-422.shared-story-highlight')).to_have_count(1)
        print(width, 'failed request retained page, retry followed story to page 62')
    except Exception:
        print('Browser diagnostics', width, errors, calls[-3:], page.url,
              [page.locator('#'+key).text_content() for key in ('news-page-label','news-notice','news-story-status')])
        raise
    finally:
        page.close()
    assert not errors, errors


if __name__ == '__main__':
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=getenv('CHROMIUM_PATH') or which('chromium'), headless=True)
        for viewport in (1366, 390, 320, 360, 430, 1024):
            check(browser, viewport)
        browser.close()
