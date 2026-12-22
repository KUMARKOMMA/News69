"""Exercise the actual reader controls using synthetic local snapshots, with requests intercepted."""
from datetime import datetime, timezone, timedelta
from os import getenv
from shutil import which
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright
from browser_news_reading import CLIENT, ORIGIN, seed

INTERVALS = dict(news=300,markets=300,commodities=900,events=10800,weekly=43200,telegram=300)


def verify(browser,width,theme):
    mobile = width < 600
    page = browser.new_page(viewport={'width':width,'height':820},is_mobile=mobile,has_touch=mobile,
                            color_scheme=theme, service_workers='block',reduced_motion='reduce')
    page.set_default_timeout(4000)
    page.add_init_script("localStorage.setItem('k69-news-theme','"+theme+"')")
    errors = []
    status = 'queued'
    page.on('pageerror',lambda e: errors.append(str(e)))
    seed()
    def local(route):
        url = urlsplit(route.request.url)
        if url.hostname != '127.0.0.1':
            return route.abort()
        now = datetime.now(timezone.utc)
        if url.path == '/api/schedule':
            row = {'status':status,'last_success_at':(now-timedelta(minutes=3)).isoformat(),
                   'boundary':round(now.timestamp()*1000),'next_at':(now+timedelta(minutes=2)).isoformat()}
            return route.fulfill(json={'server_time':now.isoformat(),'timezone':'Asia/Kolkata',
                                       'datasets':{k:dict(row,interval_seconds=v) for k,v in INTERVALS.items()}})
        if url.path == '/api/events':
            return route.fulfill(json={'status':'degraded','events':[],
                'sources':[{'name':'AAPL earnings','status':'unavailable','region':'US','days_checked':0}]})
        if url.path.startswith('/api/') and url.path not in ('/api/news','/api/news/version'):
            return route.fulfill(json={'status':'ok','items':[],'sources':[],'markets':[],'quotes':[]})
        result=CLIENT.get(url.path,query_string=url.query,base_url=ORIGIN)
        return route.fulfill(status=result.status_code,body=result.get_data(),headers={
            k:v for k,v in result.headers if k.lower() in ('content-type','content-security-policy')})
    page.route('**/*',local)
    try:
        page.goto(ORIGIN)
        expect(page.locator('#cron-news-title')).to_have_text('Queued')
        expect(page.locator('#cron-news-countdown .collection-success')).to_contain_text('IST')
        expect(page.locator('#apk-trigger')).to_be_visible()
        def check_fit():
            bounds = page.evaluate("""() => {
              const w = document.documentElement.clientWidth;
              const nodes = [...document.querySelectorAll('header.masthead button, .header-tools select, #live-clock, .collection-success')];
              return [w,document.documentElement.scrollWidth,nodes.filter(n=>n.getClientRects().length &&
              (n.getBoundingClientRect().left < -1 || n.getBoundingClientRect().right > w+1)).map(n=>n.id||n.className)];
            }""")
            assert bounds[1] <= bounds[0]+1 and not bounds[2],(width,theme,bounds)
        check_fit()
        if getenv('READER_SCREENSHOTS') and theme=='dark':
            page.screenshot(path=getenv('READER_SCREENSHOTS')+'/screen-'+str(width)+'.png')
        page.locator('#apk-trigger').click()
        expect(page.locator('#apk-details')).to_be_visible()
        page.locator('#close-preview').click()
        if mobile:
            for key in ('#site-share','#mobile-more','#mobile-saved','#mobile-digest'):
                expect(page.locator(key)).to_be_visible()
            page.evaluate("""() => {document.documentElement.style.fontSize='20px';
              document.querySelector('#live-clock').textContent='11:59:59 pm IST'}""")
            check_fit()
        status='running'
        page.goto(ORIGIN+'events/')
        expect(page.locator('#panel-horizon .shared-timer')).to_contain_text('Updating')
        page.locator('#earnings-region').select_option('US')
        expect(page.locator('#events')).to_contain_text('US earnings data unavailable')
        check_fit()
        page.evaluate("""renderEvents({events:[],status:'ok',sources:[{name:'MSFT earnings',status:'ok',days_checked:14,region:'US'}]})""")
        expect(page.locator('#events')).to_contain_text('No matching US earnings in the next 14 days')
        assert not errors,errors
        print('PASS',width,theme,'APK, header, timer, calendar',flush=True)
    finally:
        page.close()


if __name__=='__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=getenv('CHROMIUM_PATH') or which('chromium'),headless=True)
        for width in (320,360,390,430,1024,1366):
            for theme in ('dark','light'):
                verify(browser,width,theme)
        browser.close()
