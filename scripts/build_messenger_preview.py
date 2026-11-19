"""Build a disposable, read-only copy of News69 with isolated real messaging."""
import os
import re
import shutil
from pathlib import Path
os.environ['GOOGLE_ANALYTICS_ID']=''
from build_netlify import main, PUBLIC
main()
html_path=PUBLIC/'index.html'
html=html_path.read_text()
html=html.replace('<head>', '<head>\n<meta name="robots" content="noindex,nofollow">\n<link rel="stylesheet" href="/static/css/messenger_preview.css">\n<script src="/static/js/messenger_preview.js" defer></script>')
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
app.write_text(js)
for name in ('admin','email'):
 shutil.rmtree(PUBLIC/name,ignore_errors=True)
(PUBLIC/'robots.txt').write_text('User-agent: *\nDisallow: /\n')
(PUBLIC/'sitemap.xml').unlink(missing_ok=True)
headers=(PUBLIC/'_headers').read_text().replace('/*\n','/*\n  X-Robots-Tag: noindex, nofollow\n',1)
(PUBLIC/'_headers').write_text(headers)
# Chat assets have no old production cache entries; all originals keep their fingerprints.
print('Built separate messenger preview. Production admin, email writes and scheduled jobs are excluded.')
