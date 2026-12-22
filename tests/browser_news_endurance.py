"""Real-time 30 minute isolated reader check. See browser_news_reading.py for setup."""
from time import monotonic
from datetime import datetime, timezone, timedelta
from urllib.parse import urlsplit
from os import getenv
from shutil import which
from playwright.sync_api import expect, sync_playwright
from browser_news_reading import APP, CLIENT, ORIGIN, seed


def exercise(browser):
    page = browser.new_page(viewport={'width': 360, 'height': 790}, is_mobile=True,
                            has_touch=True, service_workers='block', reduced_motion='reduce')
    errors, pages, versions = [], set(), set()
    page.on('pageerror', lambda err: errors.append(str(err)))
    start, began = monotonic(), datetime.now(timezone.utc)
    version = -1
    def local(route):
        nonlocal version
        url = urlsplit(route.request.url)
        if url.hostname != '127.0.0.1':
            return route.abort()
        age = monotonic() - start
        cycle = int((age + 150) // 300)
        if cycle != version:
            seed(1-cycle, 458, cycle)
            version = cycle
        if url.path == '/api/schedule':
            saved = began + timedelta(seconds=cycle*300-150)
            data = {'status': 'ok', 'boundary': int(saved.timestamp()*1000), 'interval_seconds':300,
                    'next_at': (saved+timedelta(seconds=300)).isoformat(), 'last_success_at':saved.isoformat(),
                    'snapshot_version': APP.extensions['market_cache'].inspect('news')['updated_at']}
            return route.fulfill(json={'server_time':datetime.now(timezone.utc).isoformat(), 'datasets':{'news':data}})
        if url.path.startswith('/api/') and url.path not in ('/api/news','/api/news/version'):
            return route.fulfill(json={'status':'ok'})
        if url.path == '/api/news':
            versions.add(version)
        response = CLIENT.get(url.path, query_string=url.query, base_url=ORIGIN)
        route.fulfill(status=response.status_code, body=response.get_data(), headers={
            k:v for k,v in response.headers if k.lower() in ('content-type','content-security-policy')})
    page.route('**/*',local)
    page.goto(ORIGIN)
    expect(page.locator('#news-page-label')).to_contain_text('Page 1 of 66')
    step = 1
    for tick in range(181):
        page.wait_for_timeout(max(0,(start+tick*10-monotonic())*1000))
        page.evaluate('state.requests.news?.promise')
        number = int(page.locator('#news-page-label').inner_text().split()[1])
        articles = page.locator('#news-list .news-card').evaluate_all('cards => cards.map(c => c.dataset.articleId)')
        assert len(articles) and len(articles) == len(set(articles)) and not errors, (articles,errors)
        pages.add(number)
        print(tick,round(monotonic()-start,2),'page',number,'stories',articles[0],articles[-1],'version',version, flush=True)
        if tick == 180:
            break
        if number in (1,66):
            step = 1 if number == 1 else -1
        page.locator('#news-next' if step > 0 else '#news-previous').tap()
        expect(page.locator('#news-page-label')).to_contain_text('Page '+str(number+step)+' of ')
        assert not page.locator('#news-notice').inner_text().lower().count('could not')
    assert pages == set(range(1,67)) and len(versions) >= 6, (pages,versions)
    print('PASS',round(monotonic()-start,1),'seconds',len(pages),'pages',len(versions),'versions',len(errors),'errors')


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=getenv('CHROMIUM_PATH') or which('chromium'),headless=True)
        exercise(browser)
        browser.close()
