"""Build a disposable, read-only copy of News69 with isolated real messaging."""
import os
import hashlib
import re
import shutil
from pathlib import Path
os.environ['GOOGLE_ANALYTICS_ID']=''
from build_netlify import main, PUBLIC
main()
html_path=PUBLIC/'index.html'
html=html_path.read_text()
css_version=hashlib.sha256((PUBLIC/'static/css/messenger_preview.css').read_bytes()).hexdigest()[:12]
js_version=hashlib.sha256((PUBLIC/'static/js/messenger_preview.js').read_bytes()).hexdigest()[:12]
html=html.replace('<head>', '<head>\n<meta name="robots" content="noindex,nofollow">\n<link rel="stylesheet" href="/static/css/messenger_preview.css?build='+css_version+'">\n<script src="/static/js/messenger_preview.js?build='+js_version+'" defer></script>')
html=html.replace('<button id="tab-contact"', '<button id="tab-messenger" role="tab" aria-selected="false" aria-controls="panel-messenger" tabindex="-1" type="button">Messenger</button>\n      <button id="tab-contact"',1)
contact_panel = '<section id="panel-contact"'
assert html.count(contact_panel) == 1
html = html.replace(contact_panel, '<section id="panel-messenger" role="tabpanel" aria-labelledby="tab-messenger" hidden></section>\n    ' + contact_panel, 1)
html=html.replace('<body ', '<body data-messenger-preview="true" ',1)
html=html.replace('<a class="skip-link"','<div class="messenger-preview-banner">WORKING PREVIEW · Real chat, separate accounts · <a href="https://news69.online" target="_blank" rel="noopener noreferrer">Your live website stays unchanged</a></div>\n<a class="skip-link"',1)
html=html.replace('id="email-subscribe-open"','disabled title="Email subscriptions are disabled in this preview" id="email-subscribe-open"')
html_path.write_text(html)
app=PUBLIC/'static/js/app.js'
js=app.read_text()
needle='if (globalThis.News69Saved) card.append(globalThis.News69Saved.button(item));'
assert needle in js
js=js.replace(needle,needle+'\n    if(globalThis.News69Chat) card.append(globalThis.News69Chat.button(item));')
needle="if(globalThis.News69Saved)card.append(globalThis.News69Saved.button(item));"
assert needle in js
js=js.replace(needle,needle+"if(globalThis.News69Chat)card.append(globalThis.News69Chat.button(item));")
# The site fetches its settings before binding tab controls, sometimes after DOMContentLoaded.
tab_handlers_ready = "$('refresh-news').addEventListener('click', async () => {"
assert js.count(tab_handlers_ready) == 1
js = js.replace(tab_handlers_ready, "document.dispatchEvent(new Event('news69:dashboard-tabs-ready'));\n" + tab_handlers_ready)
app.write_text(js)
# The app is patched after the original build; fingerprint the final bytes.
app_version=hashlib.sha256(app.read_bytes()).hexdigest()[:12]
html_path.write_text(re.sub(r'(/static/js/app\.js\?[^" ]*build=)[a-f0-9]+', lambda m:m.group(1)+app_version,html_path.read_text()))
for name in ('admin','email'):
 shutil.rmtree(PUBLIC/name,ignore_errors=True)
(PUBLIC/'robots.txt').write_text('User-agent: *\nDisallow: /\n')
(PUBLIC/'sitemap.xml').unlink(missing_ok=True)
headers=(PUBLIC/'_headers').read_text().replace('/*\n','/*\n  X-Robots-Tag: noindex, nofollow\n',1)
(PUBLIC/'_headers').write_text(headers)
# Chat assets have no old production cache entries; all originals keep their fingerprints.
print('Built separate messenger preview. Production admin, email writes and scheduled jobs are excluded.')
