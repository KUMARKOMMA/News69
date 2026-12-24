"""Bounded RSS aggregation, plain-text summaries, region tags and deduplication."""

import calendar
from dataclasses import replace
import hashlib
import ipaddress
from html import unescape
import logging
import re
import unicodedata
from time import monotonic
from concurrent.futures import ThreadPoolExecutor, as_completed
from threading import Thread, Lock
from datetime import datetime, timedelta, timezone
from difflib import SequenceMatcher
from urllib.parse import urlsplit, urlunsplit, parse_qsl, urlencode, urljoin

import feedparser
from bs4 import BeautifulSoup

from feeds import get_feeds
from services.sectors import sectors_for
from services.common import CachedService, now_iso, recent
from services.http import fetch
from services.feed_security import fetch_managed_feed

log = logging.getLogger(__name__)
REGIONS = ("US", "Europe", "Asia", "India", "Macro")
RULES = [
    ("India", r"\b(nifty|sensex|rbi|india|indian|rupee|mumbai|nse|bse)\b"),
    ("Asia", r"\b(nikkei|hang seng|pboc|boj|china|chinese|japan|japanese|hong kong|asia|kospi|taiwan|israel|tel aviv|korea|korean)\b"),
    ("Europe", r"\b(ftse|dax|ecb|europe|european|eurozone|boe|london|stoxx|germany|britain|poland|france|french|italy)\b"),
    ("US", r"\b(fed|federal reserve|s&p|nasdaq|wall street|dow|us|united states|american|nvidia|alphabet|google|amazon|apple|microsoft|tesla|jetblue|boeing|coca-cola|amd|micron)\b|\bu\.s\."),
    ("Macro", r"\b(oil|gold|inflation|rates|bitcoin|crypto|brent|wti|dollar|treasury|bonds)\b"),
]


def region_for(headline, default="Macro"):
    for region, pattern in RULES:
        if re.search(pattern, headline, re.I):
            return region
    return default if default in REGIONS else "Macro"


def plain_text(value, max_chars=240, max_words=38):
    soup = BeautifulSoup(unescape(str(value or "")[:16000]), "html.parser")
    for node in soup(["script", "style", "iframe", "object"]):
        node.decompose()
    text = " ".join(soup.get_text(" ", strip=True).split())
    words = text.split()
    shortened = " ".join(words[:max_words])
    if len(shortened) > max_chars:
        shortened = shortened[:max_chars].rsplit(" ", 1)[0]
    return shortened + ("…" if shortened != text else "")


def safe_url(value):
    try:
        parsed = urlsplit(str(value or "").strip())
        if parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username or parsed.password:
            return None
        return parsed.geturl()
    except ValueError:
        return None


def rss_image_url(value, base_url):
    """Validate a feed-supplied image URL without resolving or downloading it."""
    if not isinstance(value, str) or not value or len(value) > 2048:
        return None
    try:
        parsed = urlsplit(urljoin(base_url, unescape(value.strip())))
        host = (parsed.hostname or '').rstrip('.').lower()
        if parsed.scheme != 'https' or parsed.username or parsed.password or not host or '.' not in host:
            return None
        if parsed.port not in (None, 443) or re.search(r'[\s\x00-\x1f]', parsed.geturl()):
            return None
        if host == 'localhost' or host.endswith(('.localhost', '.local', '.internal', '.lan', '.test', '.invalid')):
            return None
        if re.fullmatch(r'[0-9.]+', host):
            return None
        try:
            ipaddress.ip_address(host)
            return None
        except ValueError:
            pass
        return parsed._replace(fragment='').geturl()
    except (ValueError, TypeError):
        return None


def rss_image(entry, base_url):
    """Prefer RSS thumbnails, then image media/enclosures and embedded feed images."""
    candidates = []
    for field in ('media_thumbnail', 'media_content', 'enclosures'):
        for media in entry.get(field, []) or []:
            if not isinstance(media, dict):
                continue
            kind = str(media.get('type') or '').lower()
            medium = str(media.get('medium') or '').lower()
            url = media.get('url') or media.get('href')
            if medium and medium != 'image' or kind and not kind.startswith('image/'):
                continue
            if field == 'enclosures' and not kind.startswith('image/') and not re.search(r'\.(?:jpe?g|png|webp|avif)(?:[?#]|$)', str(url), re.I):
                continue
            candidates.append((url, media.get('width'), media.get('height')))
    fragments = [entry.get('summary', '')]
    fragments.extend(part.get('value', '') for part in entry.get('content', []) if isinstance(part, dict))
    for fragment in fragments:
        soup = BeautifulSoup(unescape(str(fragment or '')[:16000]), 'html.parser')
        for image in soup.find_all('img', limit=5):
            candidates.append((image.get('src') or image.get('data-src'), image.get('width'), image.get('height')))
    for value, width, height in candidates:
        if any(str(size or '').isdigit() and int(size) <= 2 for size in (width, height)):
            continue
        url = rss_image_url(value, base_url)
        if url:
            return url
    return None


def canonical_url(value):
    parsed = urlsplit(value)
    query = sorted((k, v) for k, v in parse_qsl(parsed.query, keep_blank_values=True)
                   if not k.lower().startswith('utm_') and k.lower() not in {'fbclid', 'gclid', 'mc_cid', 'mc_eid'})
    return urlunsplit((parsed.scheme, parsed.netloc.lower(), parsed.path.rstrip("/"), urlencode(query), ""))


def headline_key(item):
    title = unicodedata.normalize('NFKC', item['headline']).casefold()
    if item.get('delivery') == 'google_news':
        title = re.sub(r'\s+[-–—|]\s+(?:reuters|moneycontrol(?:\.com)?|axios)$', '', title)
    title = re.sub(r'([+−-])(?=\d)', lambda match: ' plus ' if match[0] == '+' else ' minus ', title)
    return ' '.join(re.findall(r'[^\W_]+', title))


def similar_title(left, right):
    # Both quick bounds preserve the 0.90 match rule, avoiding costly comparisons.
    matcher = SequenceMatcher(None, left, right)
    return matcher.real_quick_ratio() >= 0.90 and matcher.quick_ratio() >= 0.90 and matcher.ratio() >= 0.90


def deduplicate(items):
    result, urls, titles = [], set(), set()
    candidates = {}
    for item in items:
        url = canonical_url(item["url"])
        title = headline_key(item)
        if url in urls or title in titles:
            continue
        numbers = tuple(re.findall(r"[+−-]?\d+(?:\.\d+)?", item["headline"]))
        matchers = candidates.setdefault(numbers, [])
        if any(matches_headline(title, matcher) for matcher in matchers):
            continue
        result.append(item)
        urls.add(url)
        titles.add(title)
        # SequenceMatcher can reuse its index and character counts for seq2.
        matchers.append(SequenceMatcher(None, "", title))
    return result


def matches_headline(title, matcher):
    matcher.set_seq1(title)
    return matcher.real_quick_ratio() >= 0.90 and matcher.quick_ratio() >= 0.90 and matcher.ratio() >= 0.90


def prepare_groups(items):
    """Resolve similarity once during refresh, keeping each publisher's copy."""
    representatives, groups = [], {}
    for item in items:
        url = canonical_url(item['url'])
        title = headline_key(item)
        numbers = re.findall(r'[+−-]?\d+(?:\.\d+)?', item['headline'])
        group = groups.get(url)
        if group is None:
            group = next((key for previous, nums, key in representatives
                          if title == previous or numbers == nums and similar_title(title, previous)), None)
        if group is None:
            group = str(len(representatives))
            representatives.append((title, numbers, group))
        groups[url] = group
        item['_duplicate_group'] = group
    return items


def prepared_unique(items):
    # Old or injected cache entries still support the original matching behavior.
    if any('_duplicate_group' not in item for item in items):
        return deduplicate(items)
    seen, result = set(), []
    for item in items:
        if item['_duplicate_group'] not in seen:
            seen.add(item['_duplicate_group'])
            result.append(item)
    return result


def story_timestamp(item):
    """Publisher timestamps only: a feed check must never make a story newer."""
    return max(item.get('published_at') or '', item.get('updated_at') or '')


def feed_date(stamp):
    if not stamp:
        return None
    try:
        return datetime.fromtimestamp(calendar.timegm(stamp), timezone.utc)
    except (ValueError, OverflowError, TypeError, OSError):
        return None


def latest_items(snapshot, now=None):
    """Apply age limits again when a stored snapshot outlives a refresh."""
    now = now or datetime.now(timezone.utc)
    oldest, newest = now - timedelta(days=7), now + timedelta(minutes=10)
    successes = {row['id']: row.get('last_success_at') for row in snapshot.get('sources', [])}
    for item in snapshot.get('items', []):
        if item.get('stale'):
            last = successes.get(item.get('source_id'))
            if last and not recent(last, 86400):
                continue
        stamp = item.get('published_at') or item.get('updated_at')
        if stamp:
            try:
                if not oldest <= datetime.fromisoformat(stamp) <= newest:
                    continue
            except (ValueError, TypeError):
                # An unreadable timestamp is not evidence of an old publication.
                item = {**item, 'date_status': 'invalid', 'published_at': None}
        yield item


def parse_feed(raw, feed, now=None, *, published_after=None, published_before=None):
    now = now or datetime.now(timezone.utc)
    parsed = feedparser.parse(raw)
    if not parsed.get("version") and not parsed.get("entries"):
        raise ValueError("Response is not an RSS or Atom feed")
    items = []
    for entry in parsed.get("entries", [])[:60]:
        if feed.via_google:
            publisher = safe_url(entry.get("source", {}).get("href"))
            host = urlsplit(publisher).hostname if publisher else ""
            if host != feed.publisher_domain and not host.endswith("." + feed.publisher_domain):
                continue
        headline = plain_text(entry.get("title"), 240, 45)
        url = safe_url(entry.get("link"))
        if not headline or not url:
            continue
        publication = feed_date(entry.get('published_parsed'))
        edited = feed_date(dict.get(entry, 'updated_parsed'))
        stamp = publication or edited
        if published_after is not None or published_before is not None:
            if (stamp is None or (published_after is not None and stamp < published_after)
                    or (published_before is not None and stamp >= published_before)):
                continue
        elif stamp and not now - timedelta(days=7) <= stamp <= now + timedelta(minutes=10):
            continue
        published = publication.isoformat() if publication else None
        updated = edited.isoformat() if edited and now - timedelta(days=7) <= edited <= now + timedelta(minutes=10) else None
        date_status = 'published' if published else 'invalid' if entry.get('published') else 'missing'
        excerpt = "" if feed.via_google else plain_text(entry.get("summary", ""), 220, 35)
        from services.articles import useful_excerpt
        if excerpt and not useful_excerpt(excerpt, headline):
            excerpt = ""
        summary = excerpt
        items.append({
            "id": hashlib.sha256(url.encode()).hexdigest()[:20],
            "headline": headline, "summary": summary,
            "image_url": None if feed.via_google else rss_image(entry, url),
            "summary_kind": "publisher_excerpt" if excerpt else "unavailable",
            "publisher_domain": feed.publisher_domain if feed.via_google else (urlsplit(url).hostname or ""),
            "url": url, "source": feed.name, "source_id": feed.id,
            "region": region_for(headline, "US" if "/us-stocks/" in url else feed.region), "published_at": published,
            "updated_at": updated, "collected_at": now.isoformat(), "date_status": date_status,
            "stale": False, "delivery": "google_news" if feed.via_google else "direct",
        })
    if not items:
        raise ValueError("No usable recent entries in feed")
    return items


class NewsService(CachedService):
    def __init__(self, cache, ttl=300, timeout=8, feeds=None):
        super().__init__(cache, "news", ttl)
        self.archive = None
        self.feed_failures = {}
        self.feed_documents = {}
        self.documents_lock = Lock()
        self.timeout, self.feeds = timeout, feeds if feeds is not None else get_feeds()

    def fast_snapshot(self, force=False):
        """Serve immediately; a single background refresh publishes early feeds."""
        value = self.cache.get(self.key)
        if value is not None and not force:
            return self._envelope(value)
        if self.lock.acquire(blocking=False):
            old = self.cache.get(self.key, allow_stale=True)
            if old and not recent(old.get('updated_at'), 86400):
                old = None
            pending = {**(old or {'items': [], 'sources': [], 'updated_at': None}),
                       'status': 'degraded' if old else 'loading', 'refreshing': True}
            self.cache.set(self.key, pending, self.ttl)
            def refresh():
                try:
                    def publish(partial):
                        self.cache.set(self.key, {**partial, 'refreshing': True}, self.ttl)
                    result = self.load(old, publish=publish)
                    result.update(refreshing=False, last_attempt_at=now_iso())
                    self.cache.set(self.key, result, 30 if result['status'] == 'unavailable' else self.ttl)
                except Exception:
                    log.exception('Background news refresh failed')
                    self.cache.set(self.key, {**pending, 'refreshing': False,
                        'status': 'degraded' if old else 'unavailable'}, 30)
                finally:
                    self.lock.release()
            Thread(target=refresh, name='news-refresh', daemon=True).start()
        return self._envelope(self.cache.get(self.key, allow_stale=True) or
                              {'items': [], 'sources': [], 'updated_at': None,
                               'status': 'loading', 'refreshing': True})

    def homepage_headlines(self):
        """Use a small slice of the saved feed for the homepage's first paint."""
        snapshot = self.cache.get(self.key, allow_stale=True) or {}
        if not recent(snapshot.get('updated_at'), 86400):
            return []
        candidates = []
        for item in latest_items(snapshot):
            if len(candidates) == 28:
                break
            url = safe_url(item.get('url'))
            if url and item.get('headline'):
                candidates.append({**item, 'url': url})
        return prepared_unique(candidates)[:7]

    def cached_snapshot(self):
        """Return the latest in-process saved feed result without contacting publishers."""
        value = self.cache.get(self.key, allow_stale=True)
        if value is None:
            value = {'items': [], 'sources': [], 'updated_at': None,
                     'status': 'unavailable', 'refreshing': False}
        return self._envelope(value)

    def read_feed(self, feed):
        key = (feed.id, feed.url)
        with self.documents_lock:
            prior = self.feed_documents.get(key, {})
        headers = {}
        if prior.get('etag'): headers['If-None-Match'] = prior['etag']
        if prior.get('modified'): headers['If-Modified-Since'] = prior['modified']
        response = (fetch_managed_feed if feed.managed else fetch)(feed.url, timeout=self.timeout,
                    headers=headers, return_response=True)
        if isinstance(response, bytes):
            return parse_feed(response, feed)
        if response['status'] == 304:
            if not prior.get('body'): raise ValueError('Feed returned 304 without a cached document')
            # Recheck publication age, but a 304 did not collect a new document.
            items = parse_feed(prior['body'], feed)
            for item in items:
                item['collected_at'] = prior.get('collected_at') or item['collected_at']
            return items
        items = parse_feed(response['body'], feed)
        # Bound retained XML across all sources to 12 MB.
        if len(response['body']) <= 1024*1024:
            with self.documents_lock:
                self.feed_documents[key] = {**response, 'collected_at': items[0]['collected_at']}
                while sum(len(v.get('body',b'')) for v in self.feed_documents.values()) > 12*1024*1024 or len(self.feed_documents)>80:
                    self.feed_documents.pop(next(iter(self.feed_documents)))
        return items

    def load(self, old, publish=None):
        def one(feed):
            checked = now_iso()
            primary_failure = None
            if not feed.enabled:
                return [], {"id": feed.id, "name": feed.name, "status": "disabled",
                            "note": "Disabled by owner", "checked_at": checked}
            retry_key = (feed.id, feed.url, feed.fallback_url)
            failures, retry_at = self.feed_failures.get(retry_key, (0, 0))
            waiting = monotonic() < retry_at
            try:
                if waiting:
                    raise RuntimeError('Feed is waiting for its retry window')
                if not safe_url(feed.url):
                    raise ValueError("Invalid configured feed URL")
                selected = feed
                try:
                    items = self.read_feed(feed)
                except Exception as direct_error:
                    if not feed.fallback_url:
                        raise
                    primary_failure = ('NoRecentEntries' if 'No usable recent entries' in str(direct_error)
                                       else type(direct_error).__name__)
                    log.warning("Direct RSS unavailable: %s (%s); using labelled aggregator", feed.id, type(direct_error).__name__)
                    selected = replace(feed, url=feed.fallback_url, via_google=True,
                                       name=feed.name + " (via Google News)")
                    items = self.read_feed(selected)
                items = deduplicate(items)
                checked = now_iso()
                self.feed_failures.pop(retry_key, None)
                if self.archive is not None:
                    try:self.archive.submit(items)
                    except Exception:log.warning('Archive queue unavailable; live feed continues')
                return items, {"id": feed.id, "name": selected.name, "status": "ok",
                               "delivery": "google_news" if selected.via_google else "direct",
                               "primary_failure": primary_failure,
                               "note": "Publisher-checked headlines; Google News links to original articles" if selected.via_google else "",
                               "count": len(items), "checked_at": checked, "last_success_at": checked,
                               "newest_story_at": max((story_timestamp(x) for x in items), default='') or None,
                               "consecutive_failures": 0, "retry_after_seconds": 0}
            except Exception as error:
                if monotonic() >= retry_at:
                    failures += 1
                    retry_at = monotonic() + min(1800, 30 * 2 ** min(failures-1, 6))
                    self.feed_failures[retry_key] = (failures, retry_at)
                    if len(self.feed_failures) > 100:
                        self.feed_failures.pop(next(iter(self.feed_failures)))
                log.warning("RSS source unavailable: %s (%s)", feed.id, type(error).__name__)
                prior_status = next((s for s in (old or {}).get("sources", []) if s["id"] == feed.id), {})
                last_success = prior_status.get("last_success_at")
                retained = []
                if recent(last_success, 86400):
                    retained = [{**item, "stale": True} for item in latest_items(old or {})
                                if item["source_id"] == feed.id]
                return retained, {"id": feed.id, "name": feed.name, "status": "unavailable",
                                  "note": "Source unavailable" + (" · showing cached headlines" if retained else ""),
                                  "checked_at": prior_status.get('checked_at') if waiting else checked, "last_success_at": last_success,
                                  "delivery": prior_status.get('delivery'), "count": len(retained),
                                  "primary_failure": prior_status.get('primary_failure') if waiting else primary_failure,
                                  "newest_story_at": prior_status.get('newest_story_at'),
                                  "consecutive_failures": failures,
                                  "retry_after_seconds": max(0, int(retry_at-monotonic())),
                                  "failure_reason": prior_status.get('failure_reason', 'Source unavailable') if waiting else type(error).__name__}

        def combine(results, partial=False):
            items = [item for batch, _ in results for item in batch]
            sources = [status for _, status in results]
            if partial and old:
                completed = {status['id'] for status in sources}
                items.extend({**item, 'stale': True} for item in latest_items(old)
                             if item['source_id'] not in completed)
            items.sort(key=story_timestamp, reverse=True)
            good = sum(status['status'] == 'ok' for status in sources)
            # Keep each publisher's copy so source tabs do not lose syndicated stories.
            return {'items': prepare_groups(items[:60 * len(self.feeds)]), 'sources': sources,
                    'updated_at': now_iso() if good else (old or {}).get('updated_at'),
                    'status': 'ok' if good == sum(f.enabled for f in self.feeds) else 'degraded' if items else 'loading' if partial else 'unavailable'}

        results = []
        with ThreadPoolExecutor(max_workers=8) as pool:
            for future in as_completed([pool.submit(one, feed) for feed in self.feeds]):
                results.append(future.result())
                if publish:
                    publish(combine(results, partial=True))
        return combine(results)

    def filtered(self, region="", query="", limit=60, *, progressive=False, source="all", force=False,
                 stored_only=False, sector="All", offset=0, locate=""):
        result = self.cached_snapshot() if stored_only else self.fast_snapshot(force=True) if force else self.fast_snapshot() if progressive else self.snapshot()
        eligible = list(latest_items(result))
        items = eligible
        # Compute before region/source/search/limit so tabs never lose publisher recency.
        source_latest = {feed.id: None for feed in self.feeds}
        # Include a jump target even when a release is beyond the current page.
        backup_links = {}
        for item in items:
            source_id = item['source_id']
            if item.get('backup_for') == source_id and item.get('id'):
                backup_links.setdefault(source_id, item['id'])
            stamp = story_timestamp(item)
            if stamp and stamp > (source_latest.get(source_id) or ''):
                source_latest[source_id] = stamp
        if region and region != "All":
            items = [x for x in items if x["region"] == region]
        if query:
            terms = query.casefold().split()
            items = [x for x in items if all(term in (x["headline"] + " " + x["summary"]).casefold() for term in terms)]
        # Classify saved content at read time, including older cached snapshots.
        items = [{**item, 'sectors': sectors_for(item)} for item in items]
        if sector != 'All':
            items = [item for item in items if sector in item['sectors']]
        counts = {feed.id: sum(x['source_id'] == feed.id for x in items) for feed in self.feeds}
        combined = prepared_unique(items)
        counts['all'] = len(combined)
        items = [x for x in items if x['source_id'] == source] if source != 'all' else combined
        # Locate against the final ordering before slicing. A publisher's copy
        # can still exist even when All sources collapses duplicate headlines.
        if locate:
            index = next((i for i, item in enumerate(items) if item.get('id') == locate), -1)
            publisher = next((x['source_id'] for x in eligible if x.get('id') == locate), None)
            result = {**result, 'story_index': index, 'story_source': publisher}
        return {**result, "items": [{k: v for k, v in item.items() if not k.startswith("_")} for item in items[offset:offset + limit]], "total": len(items), "limit": limit, "offset": offset,
                "source": source, "sector": sector, "source_counts": counts, "source_latest": source_latest, "backup_links": backup_links}



