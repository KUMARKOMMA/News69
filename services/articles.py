"""Source-grounded short summaries, fetched lazily with bounded public-page access."""

import base64
import hashlib
import ipaddress
import json
import logging
import re
import socket
from concurrent.futures import ThreadPoolExecutor
from difflib import SequenceMatcher
from threading import Lock
from urllib.parse import urljoin, urlsplit
from urllib.robotparser import RobotFileParser

from bs4 import BeautifulSoup
from trafilatura import extract

from services.cache import MemoryTTLCache
from services.common import now_iso
from services.http import BoundedSession
from services.news import plain_text, safe_url

log = logging.getLogger(__name__)
ALLOWED_HOSTS = (
    'reuters.com', 'cnbc.com', 'economictimes.indiatimes.com', 'moneycontrol.com',
    'livemint.com', 'finance.yahoo.com', 'asia.nikkei.com', 'investing.com',
    'fool.com', '247wallst.com', 'moby.co', 'businesswire.com', 'prnewswire.com',
    'barrons.com', 'marketwatch.com', 'wsj.com', 'news.google.com',
    'axios.com', 'theguardian.com', 'bbc.com', 'bbc.co.uk', 'federalreserve.gov',
)
DNS_POOL = ThreadPoolExecutor(max_workers=4, thread_name_prefix='summary-dns')
DNS_CACHE = MemoryTTLCache(128)
USER_AGENT = 'News69SummaryBot'


class ArticleUnavailable(Exception):
    """A page cannot safely supply an accessible, relevant summary."""


def normalized(text):
    return ' '.join(re.findall(r'\w+', str(text).casefold()))


def useful_excerpt(text, headline):
    """Reject title repetitions and generic access/navigation messages."""
    text = plain_text(text, 1200, 180)
    lower = text.casefold()
    if len(text.split()) < 6 or len(text) < 35:
        return False
    if any(x in lower for x in ('enable javascript', 'access denied', 'verify you are human',
            'subscribe to continue', 'sign in to continue', 'cookies to continue', 'checking your browser')):
        return False
    if lower.startswith(('get the latest', 'read the latest', 'follow all the latest', 'find the latest')):
        return False
    a, b = normalized(text), normalized(headline)
    if not a or not b or a == b or SequenceMatcher(None, a, b).ratio() > .88:
        return False
    # Reject wrappers such as 'Moby summary of <headline>' that add no facts.
    filler = {'a','an','the','and','or','of','for','in','on','to','by','with','from','s',
              'summary','summaries','recap','overview','article','report','reports',
              'call','transcript','read','more','latest','news','inc','corp','company'}
    additional = set(a.split()) - set(b.split()) - filler
    if len(additional) < 3:
        return False
    # RSS descriptions sometimes repeat the title followed only by the source.
    if b in a and len(a) < len(b) + 35:
        return False
    return True


def validate_url(url):
    """Allow known public publishers only, including every redirect destination."""
    clean = safe_url(url)
    if not clean:
        raise ArticleUnavailable('Invalid article URL')
    parsed = urlsplit(clean)
    host = (parsed.hostname or '').lower().rstrip('.')
    try:
        port = parsed.port
    except ValueError as error:
        raise ArticleUnavailable('Invalid article port') from error
    if port not in (None, 80, 443) or not any(host == h or host.endswith('.' + h) for h in ALLOWED_HOSTS):
        raise ArticleUnavailable('Unsupported article host')
    addresses = DNS_CACHE.get(host)
    if addresses is None:
        future = DNS_POOL.submit(socket.getaddrinfo, host, parsed.port or (443 if parsed.scheme == 'https' else 80), 0, socket.SOCK_STREAM)
        try:
            addresses = sorted({info[4][0] for info in future.result(timeout=2)})
        except Exception as error:
            future.cancel()
            raise ArticleUnavailable('DNS unavailable') from error
        if not addresses or any(not ipaddress.ip_address(address).is_global for address in addresses):
            raise ArticleUnavailable('Non-public article host')
        DNS_CACHE.set(host, addresses, 300)
    if any(not ipaddress.ip_address(address).is_global for address in addresses):
        raise ArticleUnavailable('Non-public article host')
    return clean


def _get_page(url, timeout=8):
    """Manual redirects avoid following an unvalidated Location to an internal host."""
    with BoundedSession(timeout) as session:
        for _ in range(4):
            url = validate_url(url)
            response = session.get(url, allow_redirects=False, headers={'User-Agent': USER_AGENT + '/1.0'})
            if response.status_code in (301, 302, 303, 307, 308):
                destination = response.headers.get('location')
                if not destination:
                    raise ArticleUnavailable('Missing redirect target')
                url = urljoin(url, destination)
                continue
            return response, url
    raise ArticleUnavailable('Too many redirects')


def _has_paywall(soup):
    for script in soup.select('script[type="application/ld+json"]'):
        try:
            data = json.loads(script.string or script.get_text())
        except (ValueError, TypeError):
            continue
        def restricted(value):
            if isinstance(value, dict):
                if value.get('isAccessibleForFree') in (False, 'false', 'False'):
                    return True
                return any(restricted(x) for x in value.values())
            return isinstance(value, list) and any(restricted(x) for x in value)
        if restricted(data):
            return True
    visible = soup.get_text(' ', strip=True).casefold()
    return any(x in visible for x in ('subscribe to continue reading', 'subscribe to read this article', 'sign in to read the full article'))


def summarize_page(raw, headline, url):
    """Prefer public descriptions; otherwise select short relevant article sentences."""
    raw = raw[:1_500_000]
    soup = BeautifulSoup(raw, 'html.parser')
    page_title = soup.select_one('meta[property="og:title"]')
    title = page_title.get('content', '') if page_title else (soup.h1.get_text(' ', strip=True) if soup.h1 else '')
    if not title:
        raise ArticleUnavailable('Missing article title')
    words = set(normalized(headline).split())
    title_words = set(normalized(title).split())
    if len(words & title_words) < min(3, len(words)) or len(words & title_words) / max(1, min(len(words), len(title_words))) < .45:
        raise ArticleUnavailable('Page does not match headline')
    for selector in ('meta[property="og:description"]', 'meta[name="description"]', 'meta[name="twitter:description"]'):
        meta = soup.select_one(selector)
        description = meta.get('content', '') if meta else ''
        if useful_excerpt(description, headline):
            return {'summary': plain_text(description, 220, 35), 'summary_kind': 'article_metadata', 'source_url': url}
    if _has_paywall(soup):
        raise ArticleUnavailable('Restricted article; no usable public description')
    visible = soup.get_text(' ', strip=True).casefold()
    if any(x in visible for x in ('verify you are human', 'checking your browser', 'access denied', 'enable javascript and cookies to continue')):
        raise ArticleUnavailable('Page access restricted')
    soup.decompose()
    text = extract(raw, url=url, include_comments=False, include_tables=False,
                   favor_precision=True, no_fallback=True) or ''
    text = text[:24000]
    sentences = re.split(r'(?<=[.!?])\s+(?=[A-Z0-9“\"])|\n+', text)
    candidates = []
    for index, sentence in enumerate(sentences[:80]):
        sentence = ' '.join(sentence.split())
        if useful_excerpt(sentence, headline) and len(sentence.split()) <= 100:
            overlap = len(words & set(normalized(sentence).split()))
            candidates.append((overlap + 3 / (index + 1), index, sentence))
    if not candidates:
        raise ArticleUnavailable('No usable article text')
    picked = sorted(sorted(candidates, reverse=True)[:2], key=lambda x: x[1])
    summary = plain_text(' '.join(x[2] for x in picked), 220, 35)
    if not useful_excerpt(summary, headline):
        raise ArticleUnavailable('No distinct summary')
    return {'summary': summary, 'summary_kind': 'article_extract', 'source_url': url}


class ArticleSummaryService:
    """A small queue and separate cache keep full-article reads off the news path."""
    def __init__(self, timeout=8, max_workers=3, max_pending=32, ai=None):
        self.ai = ai
        self.timeout, self.max_pending = timeout, max_pending
        self.cache = MemoryTTLCache(512)
        self.robots = MemoryTTLCache(128)
        self.lock = Lock()
        self.pending = set()
        self.pool = ThreadPoolExecutor(max_workers=max_workers, thread_name_prefix='article-summary')

    def _allowed(self, url):
        url = validate_url(url)
        parsed = urlsplit(url)
        origin = parsed.scheme + '://' + parsed.netloc
        rules = self.robots.get(origin)
        if rules is None:
            try:
                response, _ = _get_page(origin + '/robots.txt', self.timeout)
            except Exception:
                self.robots.set(origin, {'status': 0, 'text': ''}, 300)
                raise
            if response.status_code == 404:
                rules = {'status': 404, 'text': ''}
            elif response.status_code == 200 and 'html' not in response.headers.get('content-type', '').lower():
                text = response.content.decode('utf-8-sig', errors='replace')
                meaningful = [line.strip() for line in text.splitlines() if line.strip() and not line.lstrip().startswith('#')]
                valid = not meaningful or any(re.match(r'(?i)user-agent\s*:', line) for line in meaningful)
                rules = {'status': 200 if valid else 0, 'text': text}
            else:
                rules = {'status': 0, 'text': ''}
            self.robots.set(origin, rules, 21600 if rules['status'] else 300)
        if rules['status'] == 0:
            raise ArticleUnavailable('Robots policy unavailable')
        if rules['status'] == 200:
            parser = RobotFileParser()
            parser.parse(rules['text'].splitlines())
            if not parser.can_fetch(USER_AGENT, url):
                raise ArticleUnavailable('Publisher robots policy disallows this fetch')
        return url

    def _read(self, url):
        # Validate policy for each redirected page, not only the initial URL.
        with BoundedSession(self.timeout) as session:
            for _ in range(4):
                url = self._allowed(url)
                response = session.get(url, allow_redirects=False, headers={'User-Agent': USER_AGENT + '/1.0'})
                if response.status_code in (301, 302, 303, 307, 308):
                    target = response.headers.get('location')
                    if not target:
                        raise ArticleUnavailable('Invalid redirect')
                    url = urljoin(url, target)
                    continue
                if response.status_code != 200 or 'html' not in response.headers.get('content-type', '').lower():
                    raise ArticleUnavailable('Article response unavailable')
                return response.content, url
        raise ArticleUnavailable('Too many article redirects')

    def _resolve(self, item):
        url = item['url']
        host = urlsplit(url).hostname
        if host != 'news.google.com':
            return self._read(url)
        publisher = item.get('publisher_domain', '')
        def matches(candidate):
            parsed = urlsplit(candidate)
            domain = parsed.hostname or ''
            return bool(publisher and (domain == publisher or domain.endswith('.' + publisher))
                        and len(parsed.path.rstrip('/')) >= 12)
        # Older public RSS URLs can contain their destination directly. This only
        # reads public URL data; no internal Google RPC or access-control bypass.
        token = urlsplit(url).path.rstrip('/').split('/')[-1]
        try:
            decoded = base64.urlsafe_b64decode(token + '=' * (-len(token) % 4)).decode('latin1')
            for candidate in re.findall(r'https?://[A-Za-z0-9./?=&_%:+#~!$()*;,@-]+', decoded):
                if matches(candidate):
                    return self._read(candidate)
        except (ValueError, UnicodeError):
            pass
        raw, resolved = self._read(url)
        if urlsplit(resolved).hostname != 'news.google.com':
            if not matches(resolved):
                raise ArticleUnavailable('Publisher mismatch')
            return raw, resolved
        soup = BeautifulSoup(raw, 'html.parser')
        candidates = []
        for node in soup.select('link[rel="canonical"][href], meta[property="og:url"][content], a[href]'):
            candidate = urljoin(resolved, node.get('href') or node.get('content') or '')
            if matches(candidate):
                score = SequenceMatcher(None, normalized(item['headline']), normalized(node.get_text(' ', strip=True))).ratio()
                candidates.append((score, candidate))
        if not candidates:
            raise ArticleUnavailable('Aggregator did not expose a public article link')
        return self._read(max(candidates)[1])

    def request(self, item):
        if not (self.ai and self.ai.enabled) and item.get('summary_kind') in ('publisher_excerpt', 'article_metadata', 'article_extract') and useful_excerpt(item.get('summary', ''), item['headline']):
            return {'status': 'ok', 'summary': item['summary'], 'summary_kind': item['summary_kind'], 'source_url': item['url']}
        # Publisher corrections invalidate briefs even when the URL/title stay unchanged.
        key = hashlib.sha256(json.dumps([item['url'], item['headline'], item.get('published_at'),
            item.get('updated_at'), item.get('summary'), item.get('summary_kind')], ensure_ascii=False).encode()).hexdigest()
        with self.lock:
            cached = self.cache.get(key)
            if cached is not None:
                return cached
            if key in self.pending:
                return {'status': 'pending'}
            if len(self.pending) >= self.max_pending:
                return {'status': 'busy'}
            self.pending.add(key)
            self.pool.submit(self._build, key, dict(item))
        return {'status': 'pending'}

    def _build(self, key, item):
        try:
            if useful_excerpt(item.get('summary', ''), item['headline']):
                result = {'status': 'ok', 'summary': plain_text(item['summary'], 220, 35),
                          'summary_kind': 'publisher_excerpt', 'source_url': item['url']}
            else:
                raw, url = self._resolve(item)
                result = {'status': 'ok', **summarize_page(raw, item['headline'], url)}
            if self.ai:
                result = self.ai.rewrite(item['headline'], result)
            result['updated_at'] = now_iso()
            # Cache only the short summary, never article HTML or full text.
            self.cache.set(key, result, 86400)
        except Exception as error:
            log.info('Article summary unavailable: %s (%s)', item.get('source_id', 'weekly'), type(error).__name__)
            self.cache.set(key, {'status': 'unavailable', 'summary': '', 'note': 'Summary unavailable. Read the original article for details.'}, 300)
        finally:
            with self.lock:
                self.pending.discard(key)

    def close(self):
        self.pool.shutdown(wait=True)

