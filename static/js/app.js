/* Safe DOM rendering, independent refresh cycles, theme and responsive filters. */
"use strict";

const $ = (id) => document.getElementById(id);
let siteConfig = {};
try { siteConfig = JSON.parse(document.body.dataset.site || '{}'); } catch { /* Defaults remain usable. */ }
const NEWS_INTERVAL = 300000;
let newsSchedule = null;
let newsServerOffset = 0;
let marketDataMeta = null;
let marketServerOffset = 0;
let marketVersionPending = false;
const marketReloadedBoundaries = {quotes: null, events: null};
const marketDataSeen = {quotes: null, events: null};
let newsBoundary = null;
let newsReloadAt = null;
let newsReloadTriggered = false;
const QUOTE_INTERVAL = Number(siteConfig.quotes_seconds || 60) * 1000;
const TELEGRAM_INTERVAL = Math.max(10, Number(siteConfig.telegram_seconds) || 10) * 1000;
const siteShare = document.getElementById('site-share');
siteShare?.addEventListener('click', async () => {
  const url = window.location.href;
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({title: document.title, url});
      return;
    } catch (error) {
      if (error.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    const status = document.getElementById('saved-news-status');
    status.textContent = 'Page link copied';
    setTimeout(() => { if (status.textContent === 'Page link copied') status.textContent = ''; }, 2500);
  } catch {
    window.prompt('Copy this page link', url);
  }
});
const NEWS_PAGE_SIZE = 7;
// Keep batch boundaries on whole pages, below the API's 200-item limit.
const NEWS_BATCH_SIZE = NEWS_PAGE_SIZE * 28;
let extraNewsBatch = null;
let newsNavigation = 0;
const state = {
  region: "All", sector: "All", source: "all", query: "", news: null, quotes: null, events: null, weekly: null,
  earningsRegion: "All", kind: "all", newsPage: 1, weeklyPage: 1, eventLimit: 6, requests: {}, sequences: {},
  lastPoll: {}, failures: {}, searchTimer: null
};

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}
function link(url, label, className) {
  let parsed;
  try { parsed = new URL(url); } catch { return element("span", className, label); }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
    return element("span", className, label);
  }
  const node = element("a", className, label);
  node.href = parsed.href;
  node.target = "_blank";
  node.rel = "noopener noreferrer";
  return node;
}
function formatTime(value, zone = "Asia/Kolkata", withDate = false) {
  if (!value || !Number.isFinite(new Date(value).getTime())) return "Time unavailable";
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: zone, ...(withDate ? { day: "numeric", month: "short" } : {}),
    hour: "2-digit", minute: "2-digit", timeZoneName: "short"
  }).format(new Date(value));
}
function relativeTime(value) {
  if (!value) return "Time not supplied";
  const diff = Math.max(0, (Date.now() - new Date(value).getTime()) / 1000);
  if (!Number.isFinite(diff)) return "Time not supplied";
  if (diff < 60) return "Just now";
  if (diff < 3600) return Math.floor(diff / 60) + "m ago";
  if (diff < 86400) return Math.floor(diff / 3600) + "h ago";
  return Math.floor(diff / 86400) + "d ago";
}
function priceText(quote) {
  if (!Number.isFinite(quote.price)) return "—";
  const options = { maximumFractionDigits: 2, minimumFractionDigits: 2 };
  if (quote.id === 'naturalgas') options.maximumFractionDigits = options.minimumFractionDigits = 3;
  if (quote.unit !== "points" && quote.kind === "asset") {
    options.style = "currency"; options.currency = quote.currency;
  }
  return new Intl.NumberFormat(quote.region === "India" ? "en-IN" : "en-US", options).format(quote.price);
}
function changeNode(quote) {
  const value = quote.change_percent;
  if (!Number.isFinite(value)) return element("div", "quote-change neutral", "Change unavailable");
  const cls = value > 0 ? "positive" : value < 0 ? "negative" : "neutral";
  return element("div", "quote-change " + cls,
    (value > 0 ? "▲ +" : value < 0 ? "▼ " : "• ") + value.toFixed(2) + "%");
}
function loading(container, count, type) {
  container.replaceChildren();
  container.setAttribute("aria-busy", "true");
  for (let i = 0; i < count; i++) {
    const card = element("div", type === "quote" ? "quote-card skeleton-card" : "skeleton-story");
    card.setAttribute("aria-hidden", "true");
    card.append(element("div", "skeleton skeleton-line short"),
      element("div", "skeleton skeleton-line " + (type === "quote" ? "price" : "")),
      element("div", "skeleton skeleton-line short"));
    container.append(card);
  }
}
function empty(container, title, message, retry) {
  const panel = element("div", "empty-state");
  panel.append(element("strong", "", title), element("div", "", message));
  if (retry) {
    const button = element("button", "", "Try again");
    button.type = "button"; button.addEventListener("click", retry); panel.append(button);
  }
  container.replaceChildren(panel);
}

// Keep validators scoped to the exact filtered URL; never reuse another source's data.
const feedResponses = new Map();
async function conditionalFeed(path, signal) {
  const saved = feedResponses.get(path);
  const headers = saved?.etag ? {'If-None-Match':saved.etag} : {};
  const response = await fetch(path, {signal, cache:'no-store', headers});
  let data;
  const unchanged = response.status === 304;
  if (unchanged) {
    if (!saved) throw new Error('No saved response for this feed');
    data = {...saved.data};
    const version = response.headers.get('X-Snapshot-Version');
    if (version) data.cache = {...data.cache, updated_at:version};
    const updated = response.headers.get('X-Updated-At');
    const scheduled = response.headers.get('X-Scheduled-At');
    if (updated) data.updated_at = updated;
    if (scheduled) data.cron_completed_at = scheduled;
  } else {
    data = await response.json();
  }
  const etag = response.headers.get('ETag') || (unchanged ? saved?.etag : null);
  if ((response.ok || unchanged) && etag && data.status !== 'pending' && data.status !== 'unavailable') {
    feedResponses.delete(path);
    feedResponses.set(path, {etag, data});
    while (feedResponses.size > 24) feedResponses.delete(feedResponses.keys().next().value);
  } else if (!response.ok && !unchanged) feedResponses.delete(path);
  return {response, data, unchanged};
}

// Shared guard for delayed retries after a visitor switches tabs.
function dataPanelVisible(name) {
  const panels = {news:['news'], quotes:['markets','assets'], events:['horizon'], weekly:['weekly'], summary:['news']};
  return (panels[name] || []).some(panel => !$('panel-' + panel).hidden);
}

async function requestData(name, path, render, timeout = 90000, replace = false, followUpPath = path) {
  if (state.requests[name] && !replace) return state.requests[name].promise;
  if (replace && state.requests[name]) state.requests[name].controller.abort();
  const controller = new AbortController();
  const sequence = (state.sequences[name] || 0) + 1;
  state.sequences[name] = sequence;
  const timer = setTimeout(() => controller.abort(), timeout);
  const promise = (async () => {
    try {
      let response, data, unchanged;
      let currentPath = path;
      do {
        ({response, data, unchanged} = await conditionalFeed(currentPath, controller.signal));
        currentPath = followUpPath;
        if (data.status !== 'pending') break;
        if (document.hidden || !dataPanelVisible(name)) return;
        const notice = $(name + '-notice');
        if (notice) notice.textContent = data.note || 'Loading latest data…';
        await new Promise((resolve, reject) => {
          const stop = () => { clearTimeout(wait); reject(new Error('Request cancelled')); };
          const wait = setTimeout(() => { controller.signal.removeEventListener('abort', stop); resolve(); }, 2000);
          controller.signal.addEventListener('abort', stop, {once:true});
          if (controller.signal.aborted) stop();
        });
      } while (!controller.signal.aborted);
      if (!response.ok && response.status !== 304 && !(response.status === 503 && data.status === "unavailable")) {
        throw new Error("Request failed");
      }
      if (sequence !== state.sequences[name]) return;
      state.lastPoll[name] = Date.now();
      state.failures[name] = false;
      if (name === 'news') {
        await render(data, controller.signal);
        if (sequence !== state.sequences[name]) return;
      } else render(data);
      if (unchanged && name === 'news') {
        const notice = $('news-notice');
        notice.textContent += (notice.textContent ? ' ' : '') + 'You’re up to date with saved headlines.';
      }
      if (data.refreshing && ['quotes','events','weekly','summary'].includes(name)) {
        setTimeout(() => { if (sequence === state.sequences[name] && !document.hidden && dataPanelVisible(name)) requestData(name, followUpPath, render, timeout, false, followUpPath); }, 3000);
      }
    } catch (error) {
      if (sequence !== state.sequences[name]) return;
      state.lastPoll[name] = Date.now();
      state.failures[name] = true;
      showFailure(name);
    } finally {
      clearTimeout(timer);
      if (sequence === state.sequences[name]) {
        delete state.requests[name];
        updateConnection();
      }
    }
  })();
  state.requests[name] = { controller, promise };
  return promise;
}
function showFailure(name) {
  const labels = { quotes: "Quotes", news: "News", events: "Calendar", summary: "Daily summary", weekly: "Weekly report" };
  const notice = $(name + "-notice");
  if (notice) notice.textContent = labels[name] + " could not refresh. " +
    (state[name] || (name === 'news' && hasHomepageHeadlines()) ? "Showing saved data; it may be out of date." : "Check your connection and try again.");
  if (name === "quotes") {
    $("indices").setAttribute("aria-busy", "false"); $("assets").setAttribute("aria-busy", "false");
    if (!state.quotes) {
      empty($("indices"), "Quotes unavailable", "The market provider did not respond.", refreshQuotes);
      empty($("assets"), "Prices unavailable", "Try refreshing again.");
    } else {
      $("indices").querySelectorAll(".quote-card").forEach(n => n.classList.add("is-stale"));
    }
  }
  if (name === "news") {
    if (sharedStoryFromLocation() && !revealedStoryId) {
      $('news-story-status').textContent = 'Could not load the shared story. Please retry.';
    }
    $("refresh-news").disabled = false;
    $("refresh-news").textContent = "↻ Reload saved news";
    $("news-list").setAttribute("aria-busy", "false");
    if (!state.news && !hasHomepageHeadlines()) empty($("news-list"), "Headlines unavailable", "No fresh response from the news service.", refreshNews);
  }
  if (name === "events") {
    $("events").setAttribute("aria-busy", "false");
    if (!state.events) empty($("events"), "Calendar unavailable", "No schedule could be loaded.", refreshEvents);
  }
  if (name === "weekly") {
    $("weekly-markets").setAttribute("aria-busy", "false"); $("weekly-news").setAttribute("aria-busy", "false");
    if (!state.weekly) {
      empty($("weekly-markets"), "Weekly prices unavailable", "Please retry the report.", refreshWeekly);
      empty($("weekly-news"), "Weekly headlines unavailable", "The report will retry when requested.");
    }
  }
  if (name === "summary" && $("summary-text")) $("summary-text").textContent = "The daily summary is unavailable.";
}

// Small browser snapshots paint returning visits before any network response.
function savePanelPreview(name, data) {
  if (siteConfig.saved_news === false || data.browser_cached || data.status === 'pending' ||
      data.status === 'unavailable' || !data.updated_at) return;
  try {
    const raw = JSON.stringify({saved_at:Date.now(), data});
    if (raw.length <= 1000000) localStorage.setItem('news69:panel:v1:' + name, raw);
  } catch { /* Storage is optional. */ }
}
function restorePanelPreviews() {
  if (siteConfig.saved_news === false) return;
  const panels = [
    ['quotes', 'quotes', 6 * 3600000, renderQuotes],
    ['events', 'events', 86400000, renderEvents],
    ['weekly', 'markets', 7 * 86400000, renderWeekly]
  ];
  for (const [name, list, maxAge, render] of panels) {
    try {
      const raw = localStorage.getItem('news69:panel:v1:' + name);
      if (!raw || raw.length > 1000000) continue;
      const saved = JSON.parse(raw);
      const age = Date.now() - saved.saved_at;
      if (!Number.isFinite(age) || age < 0 || age > maxAge ||
          !Array.isArray(saved.data?.[list])) continue;
      const data = {...saved.data, browser_cached:true, stale:true, refreshing:false};
      if (name === 'quotes') data.quotes = data.quotes.map(q => ({...q, stale:true}));
      render(data);
      const notice = $(name + '-notice');
      if (notice) notice.textContent = 'Showing saved data · checking for updates…';
    } catch { /* Ignore invalid or unavailable browser storage. */ }
  }
}
function renderQuotes(data) {
  state.quotes = data;
  savePanelPreview('quotes', data);
  $("indices").replaceChildren(); $("assets").replaceChildren();
  for (const quote of data.quotes || []) {
    if (quote.kind === "index") {
      const card = element("article", "quote-card" + (quote.stale ? " is-stale" : ""));
      const top = element("div", "quote-top");
      top.append(element("span", "market-code", quote.region));
      if (quote.stale) top.append(element("span", "status-label", "Cached"));
      else if (quote.status === "unavailable") top.append(element("span", "status-label", "Unavailable"));
      else if (quote.market_state === "closed") top.append(element("span", "mini-badge", "Closed"));
      card.append(top, element("h3", "quote-title", quote.name));
      const price = element("div", "quote-price", priceText(quote));
      price.append(element("span", "quote-unit", "pts"));
      card.append(price, changeNode(quote));
      const time = element("div", "quote-time",
        quote.observed_at ? "As of " + formatTime(quote.observed_at, quote.timezone, true) : "Awaiting provider data");
      time.title = (quote.delay_note || quote.error || "") +
        (quote.session_close ? " · Session close: " + formatTime(quote.session_close, quote.timezone, true) : "");
      card.append(time);
      if (quote.id === 'giftnifty') card.append(element('div', 'quote-time', 'NSE IX · futures · may be delayed' + (quote.contract_expiry ? ' · expiry ' + quote.contract_expiry : '')));
      if (quote.session_close) card.append(element("div", "quote-time", "Close " + formatTime(quote.session_close, quote.timezone)));
      if (Number.isFinite(quote.session_low) && Number.isFinite(quote.session_high)) {
        card.append(element("div", "quote-time", "Session range " + priceText({...quote, price:quote.session_low}) + " – " + priceText({...quote, price:quote.session_high})));
      }
      $("indices").append(card);
    } else {
      const row = element("div", "asset-row");
      const label = element("div");
      label.append(element("div", "asset-name", quote.name), element("span", "asset-symbol", quote.unit));
      const values = element("div", "asset-values");
      values.append(element("div", "asset-price", priceText(quote)), changeNode(quote));
      values.append(element("div", "quote-time", quote.stale ? "Cached · " + relativeTime(quote.fetched_at) :
        quote.observed_at ? formatTime(quote.observed_at, quote.timezone, true) : "Unavailable"));
      row.append(label, values); $("assets").append(row);
    }
  }
  const failed = (data.quotes || []).filter(q => q.status !== "ok").length;
  $("quotes-notice").textContent = failed ? failed + " instruments unavailable or cached. Available markets continue updating." : "";
  $("indices").setAttribute("aria-busy", "false"); $("assets").setAttribute("aria-busy", "false");
}

// Three visible-card requests at a time; the backend also bounds its shared queue.
function articleFingerprint(item) { return item ? JSON.stringify([item.url, item.headline, item.published_at, item.updated_at, item.summary, item.summary_kind]) : ''; }
const articleItems = new Map();
const articleResults = new Map();
const articleQueued = new Set();
const articleQueue = [];
let activeArticleRequests = 0;
const articleObserver = typeof IntersectionObserver === "function" ? new IntersectionObserver(entries => {
  for (const entry of entries) if (entry.isIntersecting) {
    articleObserver.unobserve(entry.target);
    queueArticleSummary(entry.target.dataset.articleId);
  }
}, {rootMargin:"150px"}) : null;
function paintArticleSummary(id, result) {
  const item = articleItems.get(id);
  // Keep a useful publisher brief if an optional enrichment request fails.
  if ((result.status !== 'ok' || !result.summary) && item && genuineSummary(item)) {
    result = {status:'ok', summary:item.summary, summary_kind:item.summary_kind};
  }
  for (const card of document.querySelectorAll('.news-card[data-needs-summary="true"]')) {
    if (card.dataset.articleId !== id) continue;
    const paragraph = card.querySelector('.story-summary');
    const provenance = card.querySelector('.summary-provenance');
    paragraph.textContent = result.status === 'ok' ? result.summary : 'Summary unavailable. Read the original article for details.';
    paragraph.setAttribute('aria-busy', 'false');
    provenance.textContent = result.status === 'ok' ?
      summaryProvenance(result.summary_kind) :
      'Article content could not be accessed or summarized';
    if (result.updated_at) provenance.title = 'Summary prepared ' + formatTime(result.updated_at, 'Asia/Kolkata', true);
    if (result.status === 'ok' && result.source_url && item) {
      card.querySelector('h3').replaceChildren(link(result.source_url, item.headline));
    }
  }
}
function queueArticleSummary(id) {
  const cached = articleResults.get(id);
  if (cached && cached.fingerprint === articleFingerprint(articleItems.get(id)) && Date.now() < cached.expires) { paintArticleSummary(id, cached.result); return; }
  if (articleQueued.has(id) || !articleItems.has(id)) return;
  articleQueued.add(id); articleQueue.push(id); runArticleQueue();
}
function runArticleQueue() {
  while (activeArticleRequests < 3 && articleQueue.length) {
    const id = articleQueue.shift();
    // A filter change may have removed the card before it reached the queue.
    const visible = Array.from(document.querySelectorAll('.news-card[data-needs-summary="true"]')).some(n => n.dataset.articleId === id && n.getClientRects().length);
    if (!visible) { articleQueued.delete(id); continue; }
    activeArticleRequests++;
    readArticleSummary(id).finally(() => {
      activeArticleRequests--; articleQueued.delete(id); watchArticleSummaries(); runArticleQueue();
    });
  }
}
async function readArticleSummary(id) {
  const fingerprint = articleFingerprint(articleItems.get(id));
  const deadline = Date.now() + 90000;
  const weekly = !$('panel-weekly').hidden && state.weekly?.items?.some(item => item.id === id);
  const endpoint = '/api/news/' + encodeURIComponent(id) + '/summary' + (weekly ? '?section=weekly' : '');
  let result = {status:'unavailable'};
  try {
    do {
      if (!navigator.onLine) break;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);
      let response;
      try {
        response = await fetch(endpoint, {signal:controller.signal, cache:'no-store'});
        result = await response.json();
      } finally { clearTimeout(timer); }
      if (response.status === 202 || response.status === 429) {
        await new Promise(resolve => setTimeout(resolve, 2000));
        continue;
      }
      if (!response.ok || result.status !== 'ok' || !result.summary) result = {status:'unavailable'};
      break;
    } while (Date.now() < deadline);
  } catch { result = {status:'unavailable'}; }
  if (result.status !== 'ok') result = {status:'unavailable'};
  articleResults.set(id, {result, fingerprint, expires:Date.now() + (result.status === 'ok' ? 86400000 : 300000)});
  if (articleResults.size > 500) articleResults.delete(articleResults.keys().next().value);
  if (fingerprint === articleFingerprint(articleItems.get(id))) paintArticleSummary(id, result);
}
function watchArticleSummaries() {
  if (articleObserver) articleObserver.disconnect();
  // Discard items removed by filtering; summary strings alone remain bounded.
  const present = new Set(Array.from(document.querySelectorAll('.news-card[data-article-id]')).map(n => n.dataset.articleId));
  for (const key of articleItems.keys()) if (!present.has(key)) articleItems.delete(key);
  for (const card of document.querySelectorAll('.news-card[data-needs-summary="true"]')) {
    const cached = articleResults.get(card.dataset.articleId);
    if (cached && cached.fingerprint === articleFingerprint(articleItems.get(card.dataset.articleId)) && cached.expires > Date.now()) paintArticleSummary(card.dataset.articleId, cached.result);
    else if (articleObserver) articleObserver.observe(card);
    else if (card.getClientRects().length) queueArticleSummary(card.dataset.articleId);
  }
}

function genuineSummary(item) {
  return ["publisher_excerpt", "article_metadata", "article_extract"].includes(item.summary_kind) && !!item.summary;
}
function summaryProvenance(kind) {
  return kind === 'ai_summary' ? 'AI summary · verify with the source' :
    kind === 'article_extract' ? 'Brief extracted from original article' :
    kind === 'article_metadata' ? 'Publisher summary · article description' : 'Publisher summary';
}
function rssStoryImage(item) {
  if (siteConfig.rss_images_enabled === false) return null;
  if (typeof item.image_url !== 'string' || item.image_url.length > 2048) return null;
  let url;
  try { url = new URL(item.image_url); } catch { return null; }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !host.includes('.') || /^[0-9.]+$/.test(host) || host.includes(':') ||
      /(?:^|\.)(?:localhost|local|internal|lan|test|invalid)$/.test(host)) return null;
  const anchor = link(item.url, '', 'story-image-link');
  if (anchor.tagName !== 'A') return null;
  anchor.setAttribute('aria-label', 'Read ' + item.headline);
  const image = document.createElement('img');
  image.className = 'story-image';
  image.alt = '';
  image.width = 160;
  image.height = 104;
  image.loading = 'lazy';
  image.decoding = 'async';
  image.fetchPriority = 'low';
  image.referrerPolicy = 'no-referrer';
  image.addEventListener('error', () => {
    anchor.closest('.news-card')?.classList.remove('has-story-image');
    anchor.remove();
  }, {once:true});
  image.src = url.href;
  anchor.append(image);
  return anchor;
}


function publicationTimestamp(value, story = {}) {
  const wrapper = element('span', 'story-time story-timestamp');
  const date = value ? new Date(value) : null;
  if (!date || !Number.isFinite(date.getTime())) {
    const message = story.date_status === 'invalid' || value ? 'Publication date unreadable' : 'Publication date unavailable';
    const collected = story.collected_at && Number.isFinite(Date.parse(story.collected_at));
    wrapper.textContent = collected ? message + ' · Collected ' + formatTime(story.collected_at, 'Asia/Kolkata', true) : message;
    return wrapper;
  }
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone:'Asia/Kolkata', day:'2-digit', month:'short', year:'numeric',
    hour:'2-digit', minute:'2-digit', hour12:true
  }).formatToParts(date);
  const part = type => parts.find(p => p.type === type)?.value || '';
  const label = part('day') + ' ' + part('month') + ' ' + part('year') + ' · ' +
    part('hour') + ':' + part('minute') + ' ' + part('dayPeriod').toUpperCase() + ' IST';
  const time = element('time', 'publication-date', label);
  time.dateTime = date.toISOString();
  time.title = 'Publisher publication time';
  const relative = element('small', 'publication-relative', relativeTime(value));
  relative.dataset.publishedAt = date.toISOString();
  wrapper.append(time, relative);
  return wrapper;
}

function storyCard(item, historical = false) {
    const card = element("article", "news-card");
    card.id = "story-" + item.id;
    card.dataset.articleId = item.id;
    if (!historical) {
      const image = rssStoryImage(item);
      if (image) { card.classList.add('has-story-image'); card.append(image); }
    }
    articleItems.set(item.id, item);
    const meta = element("div", "news-meta");
    const tagClass = ["US", "Europe", "Asia", "India", "Macro"].includes(item.region) ? item.region.toLowerCase() : "macro";
    meta.append(element("span", "tag tag-" + tagClass, item.region), element("span", "", item.source));
    if (item.stale) meta.append(element("span", "status-label", "Cached"));
    meta.append(publicationTimestamp(item.published_at, item));
    for (const sector of (item.sectors || []).slice(0, 2)) meta.append(element('span', 'story-sector', sector));
    const title = element("h3");
    title.append(link(item.url, item.headline));
    const text = genuineSummary(item) ? item.summary : "Reading original article for a short brief…";
    const brief = element("p", "story-summary", text);
    brief.setAttribute('aria-busy', genuineSummary(item) ? 'false' : 'true');
    card.append(meta, title, brief);
    card.append(element("small", "summary-provenance", genuineSummary(item) ? summaryProvenance(item.summary_kind) : "Reading available article content"));
    if (!genuineSummary(item) || document.body.dataset.articleAi === "true") card.dataset.needsSummary = "true";
    const arrow = element("span", "story-arrow", "↗"); arrow.setAttribute("aria-hidden", "true");
    card.append(arrow);
    if (globalThis.News69Saved) card.append(globalThis.News69Saved.actions(item, {
      filters: {source: state.source, sector: state.sector, region: state.region}
    }));
    return card;
}

const NEWS_BROWSER_CACHE = 'news69:last-news:v1';
function saveNewsPreview(data) {
  if (siteConfig.saved_news === false || state.source !== 'all' || state.region !== 'All' || state.sector !== 'All' || state.query || !data.items?.length || data.browser_cached) return;
  try { localStorage.setItem(NEWS_BROWSER_CACHE, JSON.stringify({saved_at:Date.now(), data:{...data, refreshing:false}})); } catch { /* Optional bounded browser cache. */ }
}
function restoreNewsPreview() {
  if (siteConfig.saved_news === false) return;
  try {
    const raw = localStorage.getItem(NEWS_BROWSER_CACHE);
    if (!raw || raw.length > 1000000) return;
    const cached = JSON.parse(raw);
    const age = Date.now() - cached.saved_at;
    if (!Number.isFinite(age) || age < 0 || age > 86400000 || !Array.isArray(cached.data?.items)) return;
    const items = cached.data.items.slice(0, 200);
    if (!items.length || items.some(item => !item || typeof item.id !== 'string' || typeof item.headline !== 'string' || typeof item.url !== 'string')) return;
    // Never renumber a partial offline batch. Wait for a fresh result if it aged out.
    const now = Date.now();
    if (items.some(item => {
      const stamp = Date.parse(item.published_at || item.updated_at);
      return Number.isFinite(stamp) && (stamp < now - 7 * 86400000 || stamp > now + 600000);
    })) return;
    renderNews({...cached.data, items:items.map(item => ({...item, stale:true})), refreshing:false, browser_cached:true});
  } catch { /* Ignore corrupt or unavailable storage. */ }
}
let historyView = false;
let newsProgressTimer;
let displayedNewsScope = null;
let receivedNewsVersion = null;
function newsScope() {
  return JSON.stringify([state.region, state.sector, state.source, state.query]);
}
function readingNews() {
  const list = $('news-list');
  if (!state.news?.items?.length || displayedNewsScope !== newsScope() ||
      historyView || $('panel-news').hidden || !list.querySelector('.news-card')) return false;
  return state.newsPage > 1 || list.contains(document.activeElement) ||
    (window.scrollY > 0 && list.getBoundingClientRect().top < window.innerHeight);
}
function hasHomepageHeadlines() {
  return Boolean($('news-list').querySelector('.homepage-headline'));
}
function renderNews(data, view = {}) {
  const scope = newsScope();
  if (!data.browser_cached && data.cache?.updated_at) receivedNewsVersion = data.cache.updated_at;
  document.dispatchEvent(new CustomEvent('news69:snapshot', {detail: {
    data, scope,
    active: !historyView && !$('panel-news').hidden
  }}));
  if (!data.browser_cached && typeof data.photos_enabled === 'boolean') siteConfig.rss_images_enabled = data.photos_enabled;
  clearTimeout(newsProgressTimer);
  if (data.refreshing) newsProgressTimer = setTimeout(() => { if (!document.hidden && dataPanelVisible('news')) refreshNews(); }, 1500);
  $('refresh-news').disabled = Boolean(data.refreshing);
  $('refresh-news').textContent = data.refreshing ? 'Refreshing feeds…' : '↻ Reload saved news';
  saveNewsPreview(data);
  if (((state.news?.items?.length && displayedNewsScope === scope) || hasHomepageHeadlines()) &&
      (data.status === 'unavailable' || (data.refreshing && !data.items?.length))) return;
  showNewsSnapshot(data, view);
}
function showNewsSnapshot(data, {page = 1, extra = null} = {}) {
  const scope = newsScope();
  const previous = state.news;
  const latest = $('news-latest');
  if (displayedNewsScope !== scope || previous?.browser_cached || previous?.archive_fallback) {
    latest.hidden = true;
  } else if (previous?.items?.length && data.items?.length && !data.browser_cached && !data.archive_fallback) {
    const known = new Set(previous.items.map(item => item.id));
    // An insertion can follow a pinned headline. Avoid counting old items
    // pulled into the tail of this batch by deletions.
    const firstNew = data.items.findIndex(item => !known.has(item.id));
    const added = firstNew === 0 || (firstNew > 0 && data.items.slice(firstNew + 1).some(item => known.has(item.id)));
    if (added && $('news-alert-toast').hidden) latest.hidden = false;
  }
  state.newsPage = page;
  extraNewsBatch = extra;
  displayedNewsScope = scope;
  state.news = data;
  renderSourceTabs(data);
  drawNews();
  $("news-notice").textContent = data.archive_fallback ? "Showing saved headlines while waiting for the next scheduled feed refresh." : data.browser_cached ? "Showing saved headlines while the latest news loads…" : data.refreshing ? "Updating headlines as sources respond…" : "";
  $("news-footer").textContent = data.updated_at ? (data.cron_completed_at ? "Last scheduled update " : data.archive_fallback ? "Saved headlines through " : "Feeds checked ") + new Date(data.cron_completed_at || data.updated_at).toLocaleTimeString("en-IN", {timeZone:"Asia/Kolkata",hour:"2-digit",minute:"2-digit",second:"2-digit"}) + " IST" +
    " · Brief excerpts only. Read the full story at its source." : "Waiting for available RSS sources.";
  renderSources();
}
function updateSourceSelection() {
  for (const button of document.querySelectorAll('#news-source-tabs [data-source]')) {
    const active = !historyView && button.dataset.source === state.source;
    button.setAttribute('aria-selected', String(active)); button.tabIndex = active ? 0 : -1;
  }
  const selected = $('source-' + state.source);
  if (!historyView) $('source-news-panel').setAttribute('aria-labelledby', selected.id);
  $('selected-news-source').textContent = selected.dataset.name + ' · ' + (state.region === 'All' ? 'All regions' : state.region) + (state.sector === 'All' ? '' : ' · ' + state.sector);
  $('search').placeholder = 'Search ' + selected.dataset.name.toLowerCase() + '…';
  $('clear-news-filters').hidden = state.region === 'All' && state.sector === 'All' && !state.query;
}
function sourceStoryTime(value) {
  const time = typeof value === 'string' && value ? Date.parse(value) : NaN;
  return Number.isFinite(time) && time <= Date.now() + 600000 ? time : -Infinity;
}
function orderSourceTabs(data) {
  const container = $('news-source-tabs');
  const tabs = Array.from(container.querySelectorAll('[data-source]'));
  const focused = document.activeElement;
  const restoreFocus = container.contains(focused);
  const scrollLeft = container.scrollLeft;
  tabs.forEach((button, index) => {
    if (button.dataset.sourceOrder === undefined) button.dataset.sourceOrder = String(index);
    if (data.source_latest && Object.prototype.hasOwnProperty.call(data.source_latest, button.dataset.source)) {
      button.dataset.latestStory = data.source_latest[button.dataset.source] || '';
    }
  });
  const all = tabs.find(button => button.dataset.source === 'all');
  const publishers = tabs.filter(button => button !== all).sort((a, b) => {
    const left = sourceStoryTime(a.dataset.latestStory), right = sourceStoryTime(b.dataset.latestStory);
    return left === right ? Number(a.dataset.sourceOrder) - Number(b.dataset.sourceOrder) : right > left ? 1 : -1;
  });
  const ordered = [...(all ? [all] : []), ...publishers];
  if (ordered.some((button,index) => button !== tabs[index])) {
    container.append(...ordered);
    container.scrollLeft = scrollLeft;
    if (restoreFocus && focused.isConnected) focused.focus({preventScroll:true});
  }
  const newest = publishers.find(button => Number.isFinite(sourceStoryTime(button.dataset.latestStory)));
  for (const button of publishers) {
    const stamp = button.dataset.latestStory;
    const dated = Number.isFinite(sourceStoryTime(stamp));
    const time = button.querySelector('.source-tab-time');
    const known = stamp !== undefined;
    if (time) time.textContent = dated ? 'Story ' + relativeTime(stamp) : known ? 'Story time unavailable' : 'Waiting for story time';
    button.title = dated ? 'Latest publisher story update: ' + formatTime(stamp, 'Asia/Kolkata', true) : known ? 'Publisher supplies no usable story timestamp' : 'Waiting for publisher story metadata';
    const badge = button.querySelector('.source-tab-newest');
    if (badge) badge.hidden = button !== newest;
  }
  const note = 'Sources · latest story update first' + (newest ? ' · Latest: ' + newest.dataset.name : '');
  if ($('source-order-note').textContent !== note) $('source-order-note').textContent = note;
}
function activeBackup(source) {
  return source.status === 'unavailable' && source.backup?.active === true && source.backup.count > 0;
}

function renderBackupStatus(data) {
  const panel = $('feed-backups');
  if (!panel) return;
  const rows = (data.sources || []).filter(s => activeBackup(s) &&
    (state.source === 'all' || state.source === s.id) && $('source-' + s.id));
  const entries = [];
  if (rows.length) entries.push(element('strong', '', rows.length === 1 ? 'Backup active' : 'Backups active'));
  for (const row of rows) {
    const name = $('source-' + row.id).dataset.name;
    const count = row.backup.count;
    const id = data.backup_links?.[row.id];
    const entry = element(id ? 'a' : 'span', '', name + ' · ' + row.backup.name +
      ' (' + count + (count === 1 ? ' release)' : ' releases)'));
    if (id) {
      entry.href = '#story=' + encodeURIComponent(id) + '&source=' + encodeURIComponent(row.id);
      entry.title = 'Open the latest release from ' + row.backup.name;
    }
    entries.push(entry);
  }
  panel.replaceChildren(...entries);
}

function sourceDetails(source) {
  if (!source || source.status === 'disabled') return source ? 'Disabled' : 'Not yet checked';
  const parts = [];
  if (source.status === 'unavailable') {
    if (activeBackup(source)) parts.push('Backup active · ' + source.backup.name);
    parts.push(source.count ? 'Cached headlines' : 'Source unavailable');
  }
  if (source.delivery === 'google_news') parts.push('Via Google News');
  if (source.delivery === 'direct') parts.push('Direct RSS');
  if (source.primary_failure) {
    parts.push(source.primary_failure === 'NoRecentEntries' ? 'Direct feed had no recent entries' : 'Direct feed failed');
  }
  if (/^HTTP_\d{3}$/.test(source.failure_reason || '')) parts.push(source.failure_reason.replace('_', ' '));
  const last = source.last_success_at || (source.status === 'ok' ? source.checked_at : null);
  parts.push(last ? 'Last success ' + formatTime(last, 'Asia/Kolkata', true) : 'No successful check recorded');
  if (Date.parse(source.retry_at) > Date.now()) parts.push('Retry after ' + formatTime(source.retry_at));
  return parts.join(' · ');
}

function renderSourceTabs(data) {
  renderBackupStatus(data);
  orderSourceTabs(data);
  updateSourceSelection();
  $('source-directory').replaceChildren();
  const chosen = (data.sources || []).find(source => source.id === state.source);
  $('selected-feed-status').textContent = chosen ? sourceDetails(chosen) : '';
  for (const button of document.querySelectorAll('#news-source-tabs [data-source]')) {
    const id = button.dataset.source;
    const count = data.source_counts?.[id] ?? 0;
    button.querySelector('.source-tab-count').textContent = count;
    if (id === 'all') continue;
    const status = (data.sources || []).find(s => s.id === id);
    const row = element('button', 'source-directory-row'); row.type = 'button';
    const label = element('span', '', button.dataset.name);
    label.append(element('small', '', status ? sourceDetails(status) : data.refreshing ? 'Loading…' : 'Not yet checked'));
    row.append(label, element('span', 'source-tab-count', count));
    row.addEventListener('click', () => selectNewsSource(id));
    $('source-directory').append(row);
  }
}
function selectNewsSource(id, focus = false) {
  if (id === 'history') { showNewsHistory(); return; }
  leaveNewsHistory();
  if (state.source !== id) { state.source = id; applyFilters(); }
  if (focus) { const tab = $('source-' + id); tab.focus(); tab.scrollIntoView({block:'nearest', inline:'nearest'}); }
}
$('news-source-tabs').addEventListener('click', event => {
  const tab = event.target.closest('[role=tab]'); if (tab) selectNewsSource(tab.dataset.history ? 'history' : tab.dataset.source);
});
$('news-source-tabs').addEventListener('keydown', event => {
  const tabs = Array.from($('news-source-tabs').querySelectorAll('[role=tab]'));
  const current = tabs.indexOf(event.target); if (current < 0) return;
  const next = event.key === 'ArrowRight' ? (current+1)%tabs.length : event.key === 'ArrowLeft' ? (current-1+tabs.length)%tabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length-1 : null;
  if (next !== null) { event.preventDefault(); selectNewsSource(tabs[next].dataset.history ? 'history' : tabs[next].dataset.source, true); }
});
$('clear-news-filters').addEventListener('click', () => {
  clearTimeout(state.searchTimer); state.region = 'All'; state.sector = 'All'; state.query = '';
  for (const button of $('sector-filters').querySelectorAll('[data-sector]')) { const active = button.dataset.sector === 'All'; button.classList.toggle('active', active); button.setAttribute('aria-pressed', String(active)); } $('search').value = '';
  for (const button of $('region-filters').querySelectorAll('[data-region]')) { const active = button.dataset.region === 'All'; button.classList.toggle('active', active); button.setAttribute('aria-pressed', String(active)); }
  applyFilters();
});
let revealedStoryId = null;
function sharedStoryFromLocation() {
  if (!location.hash.startsWith('#story=')) return '';
  const id = new URLSearchParams(location.hash.slice(1)).get('story');
  return /^[a-zA-Z0-9_-]{1,80}$/.test(id) ? id : '';
}

function clearSharedStory() {
  if (location.hash.startsWith('#story=')) {
    history.replaceState(history.state, '', location.pathname + location.search);
  }
  revealedStoryId = null;
  $('news-story-status').replaceChildren();
}

function useStoryFilters(params) {
  clearTimeout(state.searchTimer);
  state.query = $('search').value = '';
  const source = params.get('source');
  state.source = source && $('source-' + source)?.dataset.source === source ? source : 'all';
  for (const key of ['sector', 'region']) {
    const buttons = [...$(key + '-filters').querySelectorAll('[data-' + key + ']')];
    const selected = params.get(key);
    state[key] = buttons.some(button => button.dataset[key] === selected) ? selected : 'All';
    for (const button of buttons) {
      const active = button.dataset[key] === state[key];
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    }
  }
  updateSourceSelection();
}

function readStoryLink() {
  if (!location.hash.startsWith('#story=')) return;
  revealedStoryId = null;
  const status = $('news-story-status');
  if (!sharedStoryFromLocation()) {
    status.textContent = 'This shared story link is invalid.';
    return;
  }
  status.textContent = 'Finding the shared story…';
  useStoryFilters(new URLSearchParams(location.hash.slice(1)));
}

function sameNewsSnapshot(left, right) {
  const version = data => data?.last_attempt_at || data?.updated_at || data?.cache?.updated_at;
  return Boolean(version(left)) && version(left) === version(right) && left.total === right.total;
}

function batchForPage(data, page, extra = extraNewsBatch) {
  const start = (page - 1) * NEWS_PAGE_SIZE;
  const end = Math.min(start + NEWS_PAGE_SIZE, data.total ?? data.items?.length ?? 0);
  return [data, extra].find(batch => batch && start >= (batch.offset || 0) &&
    end <= (batch.offset || 0) + (batch.items || []).length);
}

async function loadNewsBatch(page, signal) {
  const query = newsQuery();
  const offset = Math.floor((page - 1) * NEWS_PAGE_SIZE / NEWS_BATCH_SIZE) * NEWS_BATCH_SIZE;
  query.set('offset', String(offset));
  const {response, data, unchanged} = await conditionalFeed('/api/news?' + query, signal);
  if (!(response.ok || unchanged) || !Array.isArray(data.items) || data.offset !== offset ||
      data.status === 'pending' || data.status === 'unavailable') throw Error('Page unavailable');
  return data;
}

async function goToNewsPage(page) {
  const navigation = ++newsNavigation;
  const current = state.news;
  if (!current || displayedNewsScope !== newsScope() || historyView) return;
  const scope = newsScope();
  const valid = () => navigation === newsNavigation && scope === newsScope() && !historyView;
  const notice = $('news-notice');
  if (!batchForPage(current, page)) {
    notice.textContent = 'Loading page ' + page + '…';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      const data = await loadNewsBatch(page, controller.signal);
      if (!valid()) return;
      if (!sameNewsSnapshot(state.news, data)) {
        // The feed changed while crossing a batch boundary. Keep the requested
        // page and replace both batches together, or retain the previous view.
        await refreshNews(true, false, page);
        return;
      }
      if (!batchForPage(current, page, data)) throw Error('Incomplete page');
      extraNewsBatch = data;
    } catch {
      if (valid()) notice.textContent = 'Could not load this page. Please try again.';
      return;
    } finally {
      clearTimeout(timer);
    }
  }
  ++newsNavigation;
  notice.textContent = '';
  clearSharedStory();
  if (page === 1) $('news-latest').hidden = true;
  state.newsPage = page;
  drawNews();
  scrollToNewsStart();
}

function scrollToNewsStart() {
  const firstCard = $('news-list').firstElementChild;
  if (firstCard) {
    const header = document.querySelector('.masthead');
    const headerHeight = header && ['fixed', 'sticky'].includes(getComputedStyle(header).position)
      ? header.offsetHeight + 8 : 0;
    const banner = $('news-latest');
    firstCard.style.scrollMarginTop = Math.max(headerHeight, banner.hidden ? 0 : banner.offsetHeight + 20) + 'px';
    firstCard.scrollIntoView({block: 'start'});
  } else {
    $('news-count').scrollIntoView({block: 'start'});
  }
}
function drawNews() {
  const data = state.news;
  const sharedStoryId = sharedStoryFromLocation();
  $("news-list").replaceChildren();
  $("news-list").setAttribute("aria-busy", "false");
  $("news-count").textContent = (data.total || 0) + " stories";
  if (!data.items || !data.items.length) {
    if (data.refreshing) {
      loading($("news-list"), 3, "news");
    } else if (state.source !== 'all' && (data.sources || []).some(s => s.id === state.source && s.status === 'unavailable')) {
      empty($('news-list'), 'This source is temporarily unavailable', 'Other sources are still available. Choose All sources or try again later.', () => selectNewsSource('all'));
    } else empty($("news-list"), data.status === "unavailable" ? "News sources unavailable" : "No matching headlines",
      data.status === "unavailable" ? "The dashboard will retry automatically." : "Try another sector, region or a broader search.");
  }
  const items = data.items || [];
  const total = data.total ?? items.length;
  const pages = Math.max(1, Math.ceil(total / NEWS_PAGE_SIZE));
  state.newsPage = Math.min(state.newsPage, pages);
  const batch = batchForPage(data, state.newsPage);
  const start = (state.newsPage - 1) * NEWS_PAGE_SIZE - (batch.offset || 0);
  for (const item of (batch.items || []).slice(start, start + NEWS_PAGE_SIZE)) {
    $("news-list").append(storyCard(item));
  }
  $('news-pagination').hidden = !items.length;
  $('news-previous').disabled = state.newsPage === 1;
  $('news-next').disabled = state.newsPage === pages;
  $('news-page-label').textContent = 'Page ' + state.newsPage + ' of ' + pages + ' · 7 stories per page';
  globalThis.News69Pagination?.render('news-page-numbers', state.newsPage, pages, page => {
    goToNewsPage(page);
  });
  $('news-count').textContent = items.length ? 'Showing ' + ((state.newsPage - 1) * NEWS_PAGE_SIZE + 1) + '–' + Math.min(state.newsPage * NEWS_PAGE_SIZE, total) + ' of ' + total + ' stories' : '0 stories';
  $("announcement").textContent = (data.total || 0) + " matching headlines.";
  if (!data.browser_cached) watchArticleSummaries();
  if (sharedStoryId) {
    requestAnimationFrame(() => {
      const card = document.getElementById('story-' + sharedStoryId);
      if (!card || sharedStoryFromLocation() !== sharedStoryId) return;
      let marker = card.querySelector('.shared-story-label');
      if (!marker) {
        marker = element('span', 'shared-story-label', 'Shared story');
        marker.setAttribute('aria-label', 'This is the story opened from a shared link.');
        const meta = card.querySelector('.news-meta');
        if (meta) meta.append(marker); else card.prepend(marker);
      }
      if (revealedStoryId !== sharedStoryId) {
        revealedStoryId = sharedStoryId;
        card.scrollIntoView({block: 'center', behavior: 'smooth'});
      }
      card.classList.add('shared-story-highlight');
    });
  }
}

function renderEvents(data) {
  state.events = data; savePanelPreview('events', data); drawEvents(); renderSources();
  const bad = (data.sources || []).filter(s => s.status !== "ok");
  $("events-notice").textContent = data.refreshing ? "Checking event sources in the background. Saved dates remain visible until the refresh finishes." : bad.length ? "Some event sources have limited coverage. Saved dates and estimates are labelled below." : "";
}
function drawEvents() {
  const all = (state.events?.events || []).filter(e => (state.kind === "all" || e.kind === state.kind) && (e.kind !== "earnings" || state.earningsRegion === "All" || e.region === state.earningsRegion));
  $("events").replaceChildren(); $("events").setAttribute("aria-busy", "false");
  if (!all.length) {
    const us = state.kind === 'earnings' && state.earningsRegion === 'US';
    const sources = (state.events?.sources || []).filter(row => row.region === 'US' || /^[A-Z]+ earnings/.test(row.name || ''));
    const missing = us && (!sources.length || sources.some(row => row.status !== 'ok'));
    const calendar = us && sources.some(row => row.days_checked === 14);
    empty($("events"), missing ? "US earnings data unavailable" :
      calendar ? "No matching US earnings in the next 14 days" : "No upcoming events available",
      missing ? "The provider check was incomplete. Some earnings dates may be missing." :
        "Try another category or check back after the next refresh.");
  }
  for (const event of all.slice(0, state.eventLimit)) {
    const row = element("div", "event-row");
    const parts = event.date.split("-");
    // Parse date-only values at noon UTC to avoid accidental local-day shifting.
    const day = new Date(event.date + "T12:00:00Z");
    const calendar = element("div", "event-date");
    calendar.append(element("span", "", day.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" })),
      document.createTextNode(parts[2]));
    const content = element("div");
    content.append(element("span", "event-kind", event.kind === "central_bank" ? "Monetary policy" : "Company earnings"),
      link(event.source_url, event.title, "event-title"));
    const localZone = event.region + " · " + event.timezone.replaceAll("_", " ").split("/").pop();
    content.append(element("div", "event-detail", localZone + " · Time TBA · " + parts[0]));
    if (event.status !== "scheduled") {
      content.append(element("div", "event-detail", event.status === "snapshot" ? "Saved schedule · checked " + (event.verified_at || "").slice(0, 10) :
        event.status === "stale" ? "Cached estimate" : "Estimated date"));
    }
    content.append(element("div", "event-detail", "Source: " + event.source));
    if (event.note) content.append(element("div", "event-detail", event.note));
    content.title = (event.note || "") + " Source: " + event.source;
    row.append(calendar, content); $("events").append(row);
  }
  $("more-events").hidden = state.eventLimit >= all.length;
}
function renderSources() {
  $("source-list").replaceChildren();
  const newsSources = state.news?.sources || [];
  $("source-count").textContent = newsSources.length ? " · " + newsSources.filter(s => s.status === "ok").length + "/" + newsSources.length + " news feeds" : "";
  const sources = [...newsSources, ...(state.events?.sources || [])];
  for (const source of sources) {
    const feed = newsSources.includes(source);
    const count = state.news?.source_counts?.[source.id] ?? source.count ?? 0;
    const name = feed ? (source.name || source.id).replace(/ \(via Google News\)$/, '') + ' · ' + count : source.name;
    const li = element("li", "", name);
    const up = source.status === 'ok';
    const label = feed && activeBackup(source) ? 'Backup active' : up ? (source.primary_failure ? 'Backup' : 'Available') :
      source.status === 'disabled' ? 'Disabled' : feed && source.count ? 'Cached' : 'Unavailable';
    li.append(element("span", up ? "positive" : "neutral", label));
    if (feed || source.note) li.append(element("small", "", feed ? sourceDetails(source) : source.note));
    $("source-list").append(li);
  }
}
function renderSummary(data) {
  if (!$("summary-panel")) return;
  $("summary-text").textContent = data.text || "The daily summary is unavailable.";
  $("summary-note").textContent = data.note || "";
  $("summary-sources").replaceChildren();
  $("summary-sources").className = "summary-sources";
  for (const source of data.sources || []) $("summary-sources").append(link(source.url, source.headline));
}
function updateConnection() {
  $("offline").hidden = navigator.onLine;
}
function refreshQuotes() { return requestData("quotes", "/api/quotes", renderQuotes); }
function newsQuery() {
  return new URLSearchParams({region: state.region, sector: state.sector, source: state.source, q: state.query, limit: String(NEWS_BATCH_SIZE)});
}
function readingCard() {
  if (!state.news || state.news.browser_cached || displayedNewsScope !== newsScope() ||
      historyView || $('panel-news').hidden) return null;
  const cards = [...$('news-list').querySelectorAll('.news-card[data-article-id]')];
  const visible = cards.filter(card => {
    const box = card.getBoundingClientRect();
    return box.bottom > 0 && box.top < window.innerHeight;
  });
  return cards.find(card => card.contains(document.activeElement)) ||
    visible.find(card => card.dataset.articleId === revealedStoryId) || visible[0] ||
    (state.newsPage > 1 ? cards[0] : null);
}

async function archivedStory(id, signal) {
  try {
    const response = await fetch('/api/news/history?' + new URLSearchParams({story:id, limit:'1'}), {signal});
    if (!response.ok) throw Error('Archive unavailable');
    const data = await response.json();
    if (!Array.isArray(data.items) || (data.items.length && data.items[0].id !== id)) throw Error('Incomplete lookup');
    return data.items[0] || null;
  } catch {
    return undefined;
  }
}

function explainMissingStory(record) {
  const status = $('news-story-status');
  if (record) {
    status.textContent = 'This shared story has moved to News History. ';
    status.append(link(record.url, record.headline + ' · Read at source'));
  } else {
    status.textContent = record === null
      ? 'This shared story has expired or is no longer available. You can still browse Latest News.'
      : 'This story is outside Latest News. News History could not be checked. Please retry.';
  }
  status.scrollIntoView({block:'center'});
}

// Prepare the replacement off screen. Do not combine different versions of
// the list, or overwrite a filter or page the reader chose during a request.
async function prepareNewsView(data, target, signal) {
  const {anchor, shared, page, valid} = target;
  const index = anchor ? (data.story_index ?? data.items.findIndex(item => item.id === anchor)) : -1;
  const canWiden = data.story_source !== state.source || state.region !== 'All' || state.sector !== 'All';
  if (shared && index < 0 && data.story_source && canWiden &&
      $('source-' + data.story_source)?.dataset.source === data.story_source) {
    // Older links omitted the publisher. All sources may have folded this
    // exact article into another publisher's headline.
    useStoryFilters(new URLSearchParams({source:data.story_source}));
    return refreshNews(true);
  }
  const last = Math.max(1, Math.ceil(data.total / NEWS_PAGE_SIZE));
  const next = index >= 0 ? Math.floor(index / NEWS_PAGE_SIZE) + 1 : Math.min(page, last);
  let extra = sameNewsSnapshot(state.news, data) && displayedNewsScope === newsScope() ? extraNewsBatch : null;
  if (!batchForPage(data, next, extra)) {
    extra = await loadNewsBatch(next, signal);
    if (!valid()) return;
    if (!sameNewsSnapshot(data, extra)) {
      if (!target.retried) return refreshNews(true, false, target.requested, true);
      throw Error('Headlines changed again');
    }
  }
  const batch = batchForPage(data, next, extra);
  if (!batch || (index >= 0 && batch.items[index - (batch.offset || 0)]?.id !== anchor)) {
    throw Error('Incomplete news page');
  }
  const missing = shared && index < 0;
  const archived = missing ? await archivedStory(shared, signal) : null;
  if (!valid()) return;
  const oldCard = anchor ? document.getElementById('story-' + anchor) : null;
  const before = oldCard?.getBoundingClientRect();
  const focused = oldCard?.contains(document.activeElement) ? document.activeElement : null;
  if (target.requested) {
    clearSharedStory();
    if (next === 1) $('news-latest').hidden = true;
  }
  if (shared) $('news-story-status').replaceChildren();
  renderNews(data, {page:next, extra});
  if (missing) {
    if (archived !== undefined) revealedStoryId = shared;
    explainMissingStory(archived);
  } else if (target.requested) {
    ++newsNavigation;
    scrollToNewsStart();
  } else if (anchor && index < 0) {
    $('news-story-status').textContent = data.total
      ? 'The story you were reading left this list. Showing the closest available page.'
      : 'The story you were reading left this list. There are no matching headlines right now.';
  } else if (before && index >= 0 && !shared) {
    const card = document.getElementById('story-' + anchor);
    if (card && before.bottom > 0 && before.top < window.innerHeight) {
      window.scrollBy({top: card.getBoundingClientRect().top - before.top, behavior:'instant'});
    }
    if (card && focused) {
      const controls = 'a,button';
      const position = [...oldCard.querySelectorAll(controls)].indexOf(focused);
      card.querySelectorAll(controls)[position]?.focus({preventScroll:true});
    }
  }
}

function refreshNews(replace = false, waitForSnapshot = false, requested = 0, retried = false) {
  if (window.news69TabLocked?.('news') || historyView) return;
  const scope = newsScope();
  const navigation = newsNavigation;
  const story = sharedStoryFromLocation();
  const shared = !requested && story && story !== revealedStoryId ? story : '';
  const anchor = requested ? '' : shared || readingCard()?.dataset.articleId || '';
  const query = newsQuery();
  if (anchor) query.set('locate', anchor);
  if (waitForSnapshot || !state.news || state.news.browser_cached || state.news.archive_fallback) query.set("initial", "1");
  const page = requested || (shared ? 1 : state.newsPage);
  return requestData("news", "/api/news?" + query.toString(), (data, signal) => {
    const valid = () => !signal.aborted && navigation === newsNavigation && scope === newsScope() && !historyView;
    if (!valid()) return;
    if (data.status === 'unavailable' || (data.refreshing && !data.items?.length)) {
      if (shared) $('news-story-status').textContent = 'The shared story could not be checked. Please retry.';
      return renderNews(data);
    }
    return prepareNewsView(data, {anchor, shared, page, requested, retried, valid}, signal);
  }, 90000, replace);
}

function refreshEvents(force = false) {
  const endpoint = "/api/events";
  return requestData("events", force ? endpoint + "?refresh=1" : endpoint, renderEvents, 90000, force, endpoint);
}
async function refreshAll(forceNews = false) {
  if (!navigator.onLine) { updateConnection(); return; }
  $("refresh").disabled = true;
  await Promise.allSettled([...(!$('panel-news').hidden ? [historyView ? loadHistory(historyPage) : refreshNews(forceNews === true)] : []), ...((!$('panel-markets').hidden || !$('panel-assets').hidden) ? [refreshQuotes()] : []), ...(!$('panel-horizon').hidden ? [refreshEvents(forceNews)] : []), ...(!$('panel-weekly').hidden ? [refreshWeekly(forceNews)] : []), ...(!$('panel-telegram').hidden ? [refreshTelegram(true)] : [])]);
  $("refresh").disabled = false;
  if (!$("panel-news").hidden && $("summary-panel")) requestData("summary", "/api/summary", renderSummary);
}
function applyFilters() {
  ++newsNavigation;
  extraNewsBatch = null;
  receivedNewsVersion = null;
  clearSharedStory();
  $('news-latest').hidden = true;
  document.dispatchEvent(new CustomEvent('news69:filters-changed'));
  if (historyView) leaveNewsHistory();
  clearTimeout(newsProgressTimer);
  updateSourceSelection();
  state.newsPage = 1;
  $('news-pagination').hidden = true;
  $("news-count").textContent = "Searching";
  if (!state.news) loading($("news-list"), 3, "news");
  refreshNews(true);
}
function applyTheme(theme) {
  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  $("theme").value = theme;
}
let savedTheme = siteConfig.theme || "dark";
try { savedTheme = localStorage.getItem("k69-news-theme") || siteConfig.theme || "dark"; } catch { /* Storage is optional. */ }
applyTheme(["system", "light", "dark"].includes(savedTheme) ? savedTheme : "system");
$("theme").addEventListener("change", (event) => {
  applyTheme(event.target.value);
  try { localStorage.setItem("k69-news-theme", event.target.value); } catch { /* Keep theme in memory. */ }
});
$("refresh").title = "Reload saved news and update market snapshots.";
$("refresh").addEventListener("click", () => refreshAll(true));
$("region-filters").addEventListener("click", (event) => {
  const button = event.target.closest("button[data-region]");
  if (!button) return;
  state.region = button.dataset.region;
  $('region-filters').querySelectorAll('[data-region]').forEach(n => {
    n.classList.toggle("active", n === button); n.setAttribute("aria-pressed", String(n === button));
  });
  applyFilters();
});
$('sector-filters').addEventListener('click', event => {
  const button = event.target.closest('button[data-sector]');
  if (!button || state.sector === button.dataset.sector) return;
  state.sector = button.dataset.sector;
  for (const chip of $('sector-filters').querySelectorAll('[data-sector]')) {
    const active = chip === button;
    chip.classList.toggle('active', active); chip.setAttribute('aria-pressed', String(active));
  }
  applyFilters();
});
$("search").addEventListener("input", (event) => {
  clearTimeout(state.searchTimer);
  state.query = event.target.value.trim();
  state.searchTimer = setTimeout(applyFilters, 300);
});
for (const [id, step] of [['news-previous', -1], ['news-next', 1]]) $(id).addEventListener('click', () => {
  if (!state.news) return;
  const pages = Math.max(1, Math.ceil((state.news.total ?? state.news.items?.length ?? 0) / NEWS_PAGE_SIZE));
  goToNewsPage(Math.max(1, Math.min(pages, state.newsPage + step)));
});
document.querySelectorAll(".calendar-filter").forEach(button => button.addEventListener("click", () => {
  state.kind = button.dataset.kind; state.eventLimit = 6;
  document.querySelectorAll(".calendar-filter").forEach(n => {
    n.classList.toggle("active", n === button); n.setAttribute("aria-pressed", String(n === button));
  }); drawEvents();
}));
$("more-events").addEventListener("click", () => { state.eventLimit += 8; drawEvents(); });
document.addEventListener("keydown", event => {
  if (event.key === "/" && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) {
    event.preventDefault(); $("search").focus();
  }
});
window.addEventListener("online", refreshAll);
window.addEventListener("offline", updateConnection);
document.addEventListener("visibilitychange", () => { if (!document.hidden) { poll(); if (!$('panel-telegram').hidden) refreshTelegram(false); } });
let newsVersionPending = false;
async function checkNewsVersion() {
  if (document.hidden || !navigator.onLine || $('panel-news').hidden || historyView ||
      newsVersionPending || state.requests.news) return;
  newsVersionPending = true;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch('/api/news/version', {signal: controller.signal, cache:'no-store'});
    if (!response.ok) return;
    const data = await response.json();
    document.dispatchEvent(new CustomEvent('news69:alerts-policy', {detail:data.news_alerts_enabled === true}));
    if (typeof data.tab_themes_enabled === 'boolean') document.dispatchEvent(new CustomEvent('news69:tab-themes', {detail:data.tab_themes_enabled}));
    const photosChanged = typeof data.photos_enabled === 'boolean' && data.photos_enabled !== (siteConfig.rss_images_enabled !== false);
    if (typeof data.photos_enabled === 'boolean') siteConfig.rss_images_enabled = data.photos_enabled;
    if (photosChanged && state.news && !readingNews()) drawNews();
    if (data.schedule) {
      newsSchedule = data.schedule;
      newsServerOffset = Date.parse(data.schedule.server_time) - Date.now();
      updateRefreshCountdown();
    }
    if (!document.hidden && !historyView && !$('panel-news').hidden &&
        ((data.version && data.version !== (receivedNewsVersion || state.news?.cache?.updated_at)) || photosChanged)) await refreshNews();
  } catch { /* Keep the normal refresh timer and existing headlines on failure. */ }
  finally { clearTimeout(timer); newsVersionPending = false; }
}

async function checkMarketDataVersion() {
  const marketsOpen = !$('panel-markets').hidden || !$('panel-assets').hidden;
  const eventsOpen = !$('panel-horizon').hidden;
  if (document.hidden || !navigator.onLine || (!marketsOpen && !eventsOpen) || marketVersionPending) return;
  marketVersionPending = true;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch('/api/market-data/version', {signal: controller.signal, cache:'no-store'});
    if (!response.ok) return;
    const data = await response.json();
    if (typeof data.tab_themes_enabled === 'boolean') document.dispatchEvent(new CustomEvent('news69:tab-themes', {detail:data.tab_themes_enabled}));
    marketDataMeta = data;
    marketServerOffset = Date.parse(data.server_time) - Date.now();
    for (const scope of ['quotes', 'events']) {
      const sectionOpen = scope === 'quotes' ? marketsOpen : eventsOpen;
      if (!sectionOpen || !data[scope]) continue;
      const currentVersion = data[scope].version;
      const renderedVersion = scope === 'quotes' ? state.quotes?.cache?.updated_at : state.events?.cache?.updated_at;
      const previousVersion = marketDataSeen[scope];
      if (previousVersion === null) marketDataSeen[scope] = renderedVersion || currentVersion || null;
      else if (currentVersion && currentVersion !== previousVersion) {
        marketDataSeen[scope] = currentVersion;
        if (renderedVersion !== currentVersion) {
          if (scope === 'quotes') refreshQuotes();
          else refreshEvents();
        }
      }
    }
    updateRefreshCountdown();
  } catch { /* Keep the existing saved market and calendar values on polling errors. */ }
  finally { clearTimeout(timer); marketVersionPending = false; }
}

function marketScheduleCountdown(scope) {
  const section = marketDataMeta?.[scope];
  if (!section?.schedule) return;
  const schedule = section.schedule;
  const interval = Number(schedule.interval_seconds || (scope === 'quotes' ? 60 : 21600)) * 1000;
  const now = Date.now() + marketServerOffset;
  const nextBoundary = Date.parse(schedule.next_scheduled_at);
  if (!Number.isFinite(nextBoundary)) return;
  const currentBoundary = nextBoundary - interval;
  const refreshAt = now <= currentBoundary + 30000 ? currentBoundary + 30000 : nextBoundary + 30000;
  const boundaryKey = String(refreshAt - 30000);
  const seconds = Math.max(0, Math.ceil((refreshAt - now) / 1000));
  const label = $('refresh-countdown');
  const scopeName = scope === 'quotes'
    ? (document.querySelector('.dashboard-tabs [aria-selected="true"]')?.id === 'tab-assets' ? 'Across asset classes' : 'Markets & indices')
    : 'Events';
  const last = schedule.last_success_at
    ? new Intl.DateTimeFormat('en-IN', {timeZone:'Asia/Kolkata', hour:'2-digit', minute:'2-digit', day:'numeric', month:'short'}).format(new Date(schedule.last_success_at)) + ' IST'
    : 'waiting for first scheduled refresh';
  if (schedule.status === 'running') label.textContent = scopeName + ' · Scheduled refresh running · last saved ' + last;
  else if (!navigator.onLine) label.textContent = scopeName + ' · Offline · showing saved data';
  else if (seconds === 0) label.textContent = scopeName + ' · Reloading saved data…';
  else {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remaining = hours ? hours + 'h ' + String(minutes).padStart(2, '0') + 'm'
      : String(minutes).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
    label.textContent = scopeName + ' · Next update in ' + remaining + ' · Last updated ' + last;
  }
  if (now >= refreshAt && marketReloadedBoundaries[scope] !== boundaryKey &&
      !document.hidden && navigator.onLine) {
    marketReloadedBoundaries[scope] = boundaryKey;
    if (scope === 'quotes') refreshQuotes();
    else refreshEvents();
    checkMarketDataVersion();
  }
}

function poll() {
  if (window.news69ScheduledSnapshots) return;
  if (document.hidden || !navigator.onLine) return;
  checkNewsVersion();
  if (!$('panel-markets').hidden || !$('panel-assets').hidden || !$('panel-horizon').hidden) checkMarketDataVersion();
  if (!$('panel-news').hidden && Date.now() - (state.lastPoll.news || 0) >= NEWS_INTERVAL) refreshNews();
  if (!$('panel-horizon').hidden && Date.now() - (state.lastPoll.events || 0) >= 3600000) refreshEvents();
  if (!$('panel-weekly').hidden && Date.now() - (state.lastPoll.weekly || 0) >= 3600000) refreshWeekly();
  if (!$('panel-news').hidden && $("summary-panel") && Date.now() - (state.lastPoll.summary || 0) >= 3600000) {
    requestData("summary", "/api/summary", renderSummary);
  }
}
function refreshPublicationAges() {
  document.querySelectorAll('.publication-relative[data-published-at]').forEach(node => {
    node.textContent = relativeTime(node.dataset.publishedAt);
  });
}
setInterval(refreshPublicationAges, 60000);
function setClock() {
  const now = new Date();
  $("live-clock").dateTime = now.toISOString();
  $("live-clock").textContent = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false
  }).format(now) + " IST";
}
function setToday() {
  $("today").textContent = new Intl.DateTimeFormat("en-IN", {
    weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Kolkata"
  }).format(new Date());
}
setToday(); setClock();
setInterval(setClock, 1000);
loading($("indices"), 10, "quote"); loading($("assets"), 3, "news");
if (!window.news69TabLocked?.("news") && !hasHomepageHeadlines()) {
  loading($("news-list"), 5, "news");
  if (!location.hash.startsWith('#story=')) restoreNewsPreview();
}
loading($("events"), 3, "news");
restorePanelPreviews();
// Inactive panels load only when selected.
setInterval(poll, 60000);
setInterval(() => { setToday(); if (state.news && !readingNews()) drawNews(); }, 60000);

// Accessible section tabs with arrow-key navigation.
const dashboardTabs = Array.from(document.querySelectorAll('.dashboard-tabs [role="tab"]'));
const canonicalLink = document.querySelector('link[rel="canonical"]');
const publicOrigin = new URL(canonicalLink.href).origin;
function tabFromLocation() {
  const fragment = dashboardTabs.find(tab => tab.dataset.fragment === location.hash);
  const path = location.pathname.replace(/\/$/, '') || '/';
  return fragment || dashboardTabs.find(tab => tab.pathname.replace(/\/$/, '') === path) || $('tab-news');
}
function syncPage(button) {
  const topic = button.dataset.title ? button : null;
  document.title = topic?.dataset.title || siteConfig.name || 'News 69';
  const heading = document.querySelector('.page-heading h1');
  heading.textContent = topic?.dataset.heading || button.textContent;
  const description = topic?.dataset.description || 'The indices, headlines and events moving the global economy.';
  document.querySelector('.page-heading .subtitle').textContent = description;
  document.querySelector('meta[name="description"]').content = description;
  canonicalLink.href = publicOrigin + (topic?.pathname || '/');

}
function activateTab(button, { updateUrl = true, load = true } = {}) {
  if (updateUrl && button.href !== location.href) history.pushState(null, '', button.href);
  syncPage(button);
  if (button.id !== 'tab-news') document.dispatchEvent(new CustomEvent('news69:filters-changed'));
  for (const tab of dashboardTabs) {
    const selected = tab === button;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    $(tab.getAttribute('aria-controls')).hidden = !selected;
  }
  watchArticleSummaries();
  if (!load) return;
  if (button.id === 'tab-telegram' && (!telegramVersion || Date.now() - telegramLastPoll >= TELEGRAM_INTERVAL)) refreshTelegram(false);
  if (button.id === 'tab-news') checkNewsVersion();
  if (['tab-markets','tab-assets','tab-horizon'].includes(button.id)) checkMarketDataVersion();
  if (['tab-markets','tab-assets'].includes(button.id) && (!state.quotes || Date.now() - (state.lastPoll.quotes || 0) >= QUOTE_INTERVAL)) refreshQuotes();
  if (button.id === 'tab-horizon' && (!state.events || Date.now() - (state.lastPoll.events || 0) >= 3600000)) refreshEvents();
  if (button.id === 'tab-weekly' && (!state.weekly || Date.now() - (state.lastPoll.weekly || 0) >= 3600000)) refreshWeekly();
}
for (const [index, button] of dashboardTabs.entries()) {
  button.addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    activateTab(button);
  });
  button.addEventListener('keydown', event => {
    const keys = ['ArrowRight', 'ArrowLeft', 'Home', 'End'];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? dashboardTabs.length - 1 :
      (index + (event.key === 'ArrowRight' ? 1 : -1) + dashboardTabs.length) % dashboardTabs.length;
    activateTab(dashboardTabs[next]); dashboardTabs[next].focus();
  });
}
$('refresh-news').addEventListener('click', async () => {
  $('refresh-news').disabled = true;
  $('refresh-news').textContent = 'Loading saved news…';
  clearTimeout(newsProgressTimer);
  await refreshNews(true);
});
$('earnings-region').addEventListener('change', event => {
  state.earningsRegion = event.target.value; state.eventLimit = 6;
  if (state.earningsRegion !== 'All') {
    state.kind = 'earnings';
    document.querySelectorAll('.calendar-filter').forEach(button => {
      const active = button.dataset.kind === 'earnings';
      button.classList.toggle('active', active); button.setAttribute('aria-pressed', String(active));
    });
  }
  drawEvents();
});

function refreshWeekly(force = false) {
  if (!state.weekly && !state.requests.weekly) {
    loading($("weekly-markets"), 6, "quote"); loading($("weekly-news"), 3, "news");
  }
  const endpoint = "/api/weekly";
  return requestData("weekly", force ? endpoint + "?refresh=1" : endpoint, renderWeekly, 120000, force, endpoint);
}
function drawWeeklyNews() {
  const items = state.weekly?.items || [];
  const pages = Math.max(1, Math.ceil(items.length / NEWS_PAGE_SIZE));
  state.weeklyPage = Math.min(state.weeklyPage, pages);
  $('weekly-news').replaceChildren(); $('weekly-news').setAttribute('aria-busy','false');
  if (!items.length) empty($('weekly-news'), 'No verified weekly headlines available', 'No dated stories were returned for this period. Try again later.');
  for (const item of items.slice((state.weeklyPage-1)*NEWS_PAGE_SIZE,state.weeklyPage*NEWS_PAGE_SIZE)) $('weekly-news').append(storyCard(item,true));
  $('weekly-pagination').hidden = !items.length;
  $('weekly-previous').disabled = state.weeklyPage===1;
  $('weekly-next').disabled = state.weeklyPage===pages;
  $('weekly-page-label').textContent = 'Page '+state.weeklyPage+' of '+pages+' · 7 stories per page';
  watchArticleSummaries();
}
for (const [id,step] of [['weekly-previous',-1],['weekly-next',1]]) $(id).addEventListener('click',()=>{
  state.weeklyPage=Math.max(1,state.weeklyPage+step);drawWeeklyNews();$('weekly-news').scrollIntoView({block:'start'});
});
function renderWeekly(data) {
  state.weekly = data;
  savePanelPreview('weekly', data);
  $("weekly-period").textContent = data.period_start + " – " + data.period_end + " · Previous completed week · Updated " + formatTime(data.updated_at, "Asia/Kolkata", true);
  $("weekly-notice").textContent = data.refreshing ? "Refreshing the report in the background. The saved report remains visible until it finishes." : data.status !== "ok" ? "Some weekly sources are unavailable. Missing prices and retained data are labelled." : "";
  $("weekly-markets").replaceChildren(); $("weekly-markets").setAttribute("aria-busy", "false");
  for (const market of data.markets || []) {
    const card = element("article", "weekly-market-card");
    card.append(element("h4", "", market.name), changeNode(market));
    if (Number.isFinite(market.end_close)) {
      card.append(element("p", "weekly-close", priceText({...market, price:market.start_close}) + " → " + priceText({...market, price:market.end_close})),
        element("p", "", market.baseline_date + " → " + market.end_date), element("p", "", market.timezone));
      if (market.id === 'usdinr') card.append(element('p', '', 'Rise = more INR per USD'));
      if (market.stale) card.append(element("p", "status-label", "Cached historical prices"));
    } else card.append(element("p", "", "Historical prices unavailable"));
    $("weekly-markets").append(card);
  }
  drawWeeklyNews();
  $("weekly-sources").replaceChildren();
  for (const source of data.sources || []) $("weekly-sources").append(element("li", "", source.name + " · " + source.status));
  $("weekly-sources").append(element("li", "", data.methodology));
  watchArticleSummaries();
}
$("refresh-weekly").addEventListener("click", async () => {
  $("refresh-weekly").disabled = true;
  try { await refreshWeekly(true); } finally { $("refresh-weekly").disabled = false; }
});

// Telegram text is inserted as textContent; no remote HTML enters the DOM.
let telegramPending = false;
let telegramLastPoll = 0;
let telegramItems = [], telegramPage = 1, telegramNote = '';
let telegramTotal = null, telegramVersion = null;
// Keep expanded posts open across automatic refreshes without retaining deleted copies.
const telegramExpanded = new Set();
function telegramPostTime(value) {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat('en-IN', {timeZone:'Asia/Kolkata', day:'numeric',
        month:'short', year:'numeric', hour:'2-digit', minute:'2-digit', second:'2-digit'}).format(date) + ' IST'
    : 'Time unavailable';
}
function telegramPostText(text) {
  const body = element('p', 'telegram-text');
  // Only validated HTTP(S) links become anchors. All publisher text stays text.
  const urls = /https?:\/\/[^\s<>"']+/g;
  let previous = 0;
  for (const match of text.matchAll(urls)) {
    const url = match[0].replace(/[.,!?;:)]+$/, '');
    body.append(document.createTextNode(text.slice(previous, match.index)));
    body.append(link(url, url, 'telegram-inline-link'));
    previous = match.index + url.length;
  }
  body.append(document.createTextNode(text.slice(previous)));
  return body;
}
function renderTelegramPosts() {
  telegramItems = telegramItems.filter(post => !post.expires_at || Date.parse(post.expires_at) > Date.now());
  const activeIds = new Set(telegramItems.map(post => String(post.id)));
  for (const id of telegramExpanded) if (!activeIds.has(id)) telegramExpanded.delete(id);
  const pages = Math.max(1,Math.ceil((telegramTotal ?? telegramItems.length)/10));
  telegramPage = Math.min(pages,Math.max(1,telegramPage));
  const cards = (telegramTotal === null ? telegramItems.slice((telegramPage-1)*10,telegramPage*10) : telegramItems).map(post => {
    const card = element('article', 'news-card telegram-card');
    const id = String(post.id);
    const text = String(post.text || '');
    const meta = element('div', 'news-meta telegram-post-header');
    const identity = element('div', 'telegram-identity');
    const posted = element('time', 'story-time', 'Posted ' + telegramPostTime(post.published_at));
    if (post.published_at) posted.dateTime = post.published_at;
    identity.append(posted);
    meta.append(identity);
    card.append(meta);
    if (post.expires_at) card.dataset.expiresAt = post.expires_at;
    if (text) {
      const body = telegramPostText(text);
      body.id = 'telegram-text-' + id.replace(/[^a-zA-Z0-9_-]/g, '-');
      card.append(body);
      if (text.length > 700) {
        const toggle = element('button', 'refresh-button telegram-read-more');
        toggle.type = 'button';
        toggle.setAttribute('aria-controls', body.id);
        const update = () => {
          const expanded = telegramExpanded.has(id);
          body.replaceChildren(...telegramPostText(expanded ? text : text.slice(0,700) + '…').childNodes);
          toggle.textContent = expanded ? 'Show less' : 'Read more';
          toggle.setAttribute('aria-expanded', String(expanded));
        };
        toggle.addEventListener('click', () => {
          if (telegramExpanded.has(id)) telegramExpanded.delete(id);
          else telegramExpanded.add(id);
          update();
        });
        update(); card.append(toggle);
      }
    } else if (!post.has_media) card.append(element('p', 'telegram-text', 'This post has no text.'));
    if (post.has_media) {
      const attachment = element('div', 'telegram-attachment');
      attachment.append(link(post.url, 'View attachment on Telegram ↗', 'telegram-inline-link'));
      card.append(attachment);
    }
    return card;
  });
  $('telegram-posts').replaceChildren(...cards);
  $('telegram-notice').textContent = telegramNote || (!telegramItems.length ? 'No active posts.' : '');
  $('telegram-pagination').hidden = !(telegramTotal ?? telegramItems.length);
  $('telegram-previous').disabled = telegramPage <= 1;
  $('telegram-next').disabled = telegramPage >= pages;
  globalThis.News69Pagination?.render('telegram-page-numbers', telegramPage, pages, changeTelegramPage);
}

async function changeTelegramPage(page) {
  const previousPage = telegramPage;
  if (telegramTotal === null) {
    telegramPage = page;
    renderTelegramPosts();
  } else {
    await refreshTelegram(true, page);
  }
  if (telegramPage !== previousPage && !$('panel-telegram').hidden) {
    window.scrollTo({top: 0, behavior: 'instant'});
  }
}

$('telegram-previous').addEventListener('click', () => changeTelegramPage(telegramPage - 1));
$('telegram-next').addEventListener('click', () => changeTelegramPage(telegramPage + 1));
let telegramLoad = null;
function refreshTelegram(force = false, page = telegramPage) {
  if (!telegramLoad) {
    telegramLoad = loadTelegramFeed(page).finally(() => { telegramLoad = null; });
  }
  return telegramLoad;
}

async function loadTelegramFeed(page) {
  telegramPending = true;
  updateTelegramCountdown();
  $('telegram-posts').setAttribute('aria-busy', 'true');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    // Fetch the complete bounded feed once; paginate locally without another upstream read.
    const {response, data} = await conditionalFeed('/api/telegram', controller.signal);
    if (!response.ok && response.status !== 304) throw new Error(data.note || 'Telegram feed unavailable');
    if (!Array.isArray(data.items)) throw new Error('Invalid response');
    if (typeof data.channel === 'string' && /^[a-z][a-z0-9_]{4,31}$/.test(data.channel)) {
      const join = $('telegram-channel-link');
      if (join) join.href = 'https://t.me/' + data.channel;
    }
    telegramItems = data.items;
    telegramTotal = null;
    telegramPage = page;
    telegramVersion = data.refreshing ? null : data.version;
    // Suppress the routine feed caption while preserving actionable status messages.
    telegramNote = data.note === 'Showing the most recent text posts available from Telegram.' ? '' : (data.note || '');
    renderTelegramPosts();
    $('telegram-updated').textContent = data.updated_at ? 'Latest post: ' + new Date(data.updated_at).toLocaleTimeString('en-IN', {timeZone:'Asia/Kolkata', hour:'2-digit', minute:'2-digit', second:'2-digit'}) + ' IST' : 'Waiting for channel posts';
  } catch {
    // Do not keep an unverified copy of a post the owner may have deleted.
    telegramItems = []; telegramTotal = 0; telegramVersion = null; renderTelegramPosts();
    $('telegram-updated').textContent = 'Latest posts could not be verified';
    $('telegram-notice').textContent = 'Telegram’s public preview could not be read. Try Refresh posts again, or open the channel in Telegram.';
  } finally {
    clearTimeout(timer); telegramPending = false;
    telegramLastPoll = Date.now();
    updateTelegramCountdown();
    $('telegram-posts').setAttribute('aria-busy', 'false');
  }
}
let telegramImporting = false;
$('refresh-telegram').addEventListener('click', async () => {
  if (telegramImporting) return;
  const button = $('refresh-telegram');
  const notice = $('telegram-import-status');
  telegramImporting = true;
  button.disabled = true;
  button.textContent = 'Importing posts…';
  notice.textContent = 'Checking the channel for new posts…';
  try {
    const response = await fetch('/api/telegram/refresh', {
      method: 'POST', headers: { 'X-News69-Refresh': '1' }, signal: AbortSignal.timeout(25000)
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error?.message || 'Could not import posts right now.');
    // A poll started before the import can still contain the old snapshot.
    await telegramLoad;
    await refreshTelegram(true, 1);
    notice.textContent = result.status === 'paused' ? 'Imports are paused by the owner.'
      : result.status === 'busy' ? 'An import is already running. Check again shortly.'
      : result.status === 'recent' ? 'Refresh was requested recently. Showing the latest saved posts.'
      : result.imported === 1 ? 'Imported 1 new post.'
      : result.imported > 1 ? 'Imported ' + result.imported + ' new posts.'
      : 'No new posts to import.';
  } catch (error) {
    notice.textContent = error.name === 'TimeoutError' ? 'The import took too long. Try again shortly.' : error.message;
  } finally {
    telegramImporting = false;
    button.disabled = false;
    button.textContent = '↻ Refresh posts';
  }
});
function updateTelegramCountdown() { updateRefreshCountdown(); }
function updateNewsCountdown(now) {
  const boundary = Math.floor(now / NEWS_INTERVAL) * NEWS_INTERVAL;
  if (newsBoundary === null) {
    newsBoundary = boundary;
    newsReloadAt = now < boundary + 30000 ? boundary + 30000 : boundary + NEWS_INTERVAL + 30000;
  } else if (boundary > newsBoundary) {
    newsBoundary = boundary;
    newsReloadAt = boundary + 30000;
    newsReloadTriggered = false;
  }
  if (!window.news69ScheduledSnapshots) {
    const elapsed = now - boundary;
    const graceWindow = newsReloadAt === boundary + 30000 && elapsed <= 30000;
    const untilCron = Math.max(0, Math.ceil((boundary + NEWS_INTERVAL - now) / 1000));
    const seconds = graceWindow ? Math.max(0, Math.ceil((newsReloadAt - now) / 1000)) : untilCron;
    const ring = $('cron-news-ring');
    $('cron-news-title').textContent = graceWindow
      ? (seconds ? 'Next update in' : 'Updating headlines…') : 'Next update in';
    $('cron-news-clock').textContent = graceWindow
      ? '00:' + String(seconds).padStart(2, '0')
      : String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
    $('cron-news-seconds').textContent = graceWindow ? String(seconds) : '↻';
    ring.style.setProperty('--cron-progress', graceWindow
      ? (Math.min(30, seconds) / 30 * 100) + '%'
      : (seconds / (NEWS_INTERVAL / 1000) * 100) + '%');
  }

  if (!window.news69ScheduledSnapshots && now >= newsReloadAt && !newsReloadTriggered &&
      !document.hidden && navigator.onLine && !historyView) {
    newsReloadTriggered = true;
    $('refresh-news').disabled = true;
    $('refresh-news').textContent = 'Loading saved news…';
    refreshNews(true);
    checkNewsVersion();
  }
}

function updateRefreshCountdown() {
  const label = $('refresh-countdown');
  const selected = document.querySelector('.dashboard-tabs [aria-selected="true"]');
  if (window.news69ScheduledSnapshots && !historyView) return;
  if (selected?.id === 'tab-news' && !historyView) {
    if (!newsSchedule) { label.textContent = 'Checking scheduled news update times…'; return; }
    const now = Date.now() + newsServerOffset;
    updateNewsCountdown(now);
    const boundary = Math.floor(now / NEWS_INTERVAL) * NEWS_INTERVAL;
    const next = boundary + NEWS_INTERVAL;
    const waiting = now - boundary >= 10000 &&
      (!newsSchedule.last_success_at || Date.parse(newsSchedule.last_success_at) < boundary);
    const remaining = Math.max(0, Math.ceil((next - now) / 1000));
    const stamp = value => new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit',
      day: 'numeric', month: 'short'
    }).format(new Date(value)) + ' IST';
    const last = newsSchedule.last_success_at ? stamp(newsSchedule.last_success_at) : 'Awaiting a confirmed scheduled update';
    const status = !navigator.onLine ? 'Offline · showing saved news'
      : newsSchedule.status === 'running' ? 'Updating news…'
      : newsSchedule.status === 'failed' ? 'Last scheduled update failed · showing saved news'
      : (waiting ? 'Waiting for new headlines to be saved · ' : '') + 'Next scheduled update: ' + stamp(next) + ' · ' + String(Math.floor(remaining / 60)).padStart(2, '0') + ':' + String(remaining % 60).padStart(2, '0') + ' remaining';
    label.textContent = 'Last updated: ' + last + ' · ' + status;
    return;
  }
  if (selected?.id === 'tab-markets' || selected?.id === 'tab-assets') {
    if (!marketDataMeta) { label.textContent = 'Checking scheduled market data updates…'; return; }
    marketScheduleCountdown('quotes');
    return;
  }
  if (selected?.id === 'tab-horizon') {
    if (!marketDataMeta) { label.textContent = 'Checking scheduled events update…'; return; }
    const savedAt = Date.parse(state.events?.updated_at || '');
    const remaining = Math.max(0, Math.ceil(((state.lastPoll.events || Date.now()) + 3600000 - Date.now()) / 1000));
    label.textContent = state.requests.events || state.events?.refreshing
      ? 'Events · Checking sources in the background…'
      : 'Events · Next check in ' + Math.floor(remaining / 60) + 'm · Last updated ' +
        (Number.isFinite(savedAt) ? formatTime(state.events.updated_at, 'Asia/Kolkata', true) : 'Awaiting first update');
    return;
  }
  const schedules = {
    'tab-news': historyView ? ['history', 60000, () => loadHistory(historyPage, historyPage > 1)] : ['news', NEWS_INTERVAL, refreshNews],
    'tab-markets': ['quotes', QUOTE_INTERVAL, refreshQuotes],
    'tab-assets': ['quotes', QUOTE_INTERVAL, refreshQuotes],
    'tab-horizon': ['events', 3600000, refreshEvents],
    'tab-weekly': ['weekly', 3600000, refreshWeekly],
    'tab-telegram': ['telegram', TELEGRAM_INTERVAL, () => { if (!telegramImporting) refreshTelegram(); }]
  };
  const schedule = schedules[selected?.id];
  if (!schedule) { label.textContent = 'Contact Us · no live data to refresh'; return; }
  if (!navigator.onLine) { label.textContent = 'Auto-refresh paused · offline'; return; }
  if (document.hidden) { label.textContent = 'Auto-refresh paused · page inactive'; return; }
  const [name, interval, refresh] = schedule;
  const pending = name === 'history' ? historyBusy : name === 'telegram' ? telegramPending : !!state.requests[name];
  if (pending) { label.textContent = selected.textContent + ' · refreshing…'; return; }
  const last = name === 'telegram' ? telegramLastPoll : (state.lastPoll[name] || 0);
  const seconds = Math.max(0, Math.ceil((interval - (Date.now() - last)) / 1000));
  const minutes = Math.floor(seconds / 60);
  const formatted = minutes ? minutes + 'm ' + String(seconds % 60).padStart(2, '0') + 's' : seconds + 's';
  label.textContent = selected.textContent + ' · next refresh in ' + formatted;
  if (seconds === 0) refresh();
}
setInterval(updateRefreshCountdown, 1000);
document.addEventListener('visibilitychange', updateRefreshCountdown);
document.addEventListener('visibilitychange', checkNewsVersion);
window.addEventListener('online', checkNewsVersion);
window.addEventListener('online', updateRefreshCountdown);
window.addEventListener('offline', updateRefreshCountdown);

// Expired website copies disappear even while the feed response is cached.
setInterval(() => {
  if (telegramItems.some(post => post.expires_at && Date.parse(post.expires_at) <= Date.now())) renderTelegramPosts();
}, 1000);

// Archive filters are independent from the live publisher/region selection.
let historySnapshot = '', historyPage = 1, historyTotal = 0, historyBusy = false, historySerial = 0, historyController, historySearchTimer;
function istDay(offset=0) {
  const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const value=new Date(day+'T12:00:00Z');value.setUTCDate(value.getUTCDate()+offset);return value.toISOString().slice(0,10);
}
function showNewsHistory() {
  ++newsNavigation;
  document.dispatchEvent(new CustomEvent('news69:filters-changed'));
  historyView=true;
  $('sector-filters').hidden=true;
  for(const tab of $('news-source-tabs').querySelectorAll('[role=tab]')) {const active=tab.id==='source-history';tab.setAttribute('aria-selected',String(active));tab.tabIndex=active?0:-1;}
  $('current-news-controls').hidden=false;$('current-news-controls').querySelector('.search-box').hidden=true;
  for(const button of $('region-filters').querySelectorAll('[data-region]')){button.classList.remove('active');button.setAttribute('aria-pressed','false');}
  $('source-history').classList.add('active');$('source-history').setAttribute('aria-pressed','true');
  $('source-news-panel').hidden=true;$('history-news-panel').hidden=false;
  $('source-history').focus();$('source-history').scrollIntoView({block:'nearest',inline:'nearest'});
  loadHistory();
}
function leaveNewsHistory() {
  $('sector-filters').hidden=false;
  historyView=false;$('source-history').setAttribute('aria-pressed','false');$('source-history').classList.remove('active');
  $('current-news-controls').querySelector('.search-box').hidden=false;
  for(const button of $('region-filters').querySelectorAll('[data-region]')){const active=button.dataset.region===state.region;button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));}
  $('current-news-controls').hidden=false;$('source-news-panel').hidden=false;$('history-news-panel').hidden=true;
  updateSourceSelection();
}
function historyRange(range) {
  $('history-from').value=range==='week'?'':istDay(range==='today'?0:-1);
  $('history-to').value=range==='week'?'':istDay(range==='today'?0:-1);
  for(const button of document.querySelectorAll('[data-history-range]')) {const active=button.dataset.historyRange===range;button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));}
}
function renderHistoryPageNumbers(disabled=false) {
  globalThis.News69Pagination?.render('history-page-numbers', historyPage,
    Math.max(1,Math.ceil(historyTotal/NEWS_PAGE_SIZE)), async page => {
      await loadHistory(page,true); $('history-count').scrollIntoView({block:'start'});
    }, disabled);
}
function historyQueryFilters() {
  const params = new URLSearchParams({
    source: $('history-source').value,
    region: $('history-region').value,
    q: $('history-search').value.trim(),
  });
  if ($('history-from').value) params.set('from', $('history-from').value);
  if ($('history-to').value) params.set('to', $('history-to').value);
  if (historySnapshot) params.set('as_of', historySnapshot);
  return params;
}

async function loadHistory(targetPage=1, keepSnapshot=false) {
  if(targetPage!==1&&historyBusy)return;
  const page=Math.max(1,Number(targetPage)||1);
  if(!keepSnapshot)historySnapshot='';
  historyController?.abort();
  const serial=++historySerial;historyBusy=true;renderHistoryPageNumbers(true);historyController=new AbortController();const controller=historyController;
  const timer=setTimeout(()=>controller.abort(),30000);
  $('refresh-history').disabled=true;$('history-previous').disabled=true;$('history-next').disabled=true;$('history-list').setAttribute('aria-busy','true');
  if(page===1){$('history-pagination').hidden=true;loading($('history-list'),3,'news');}
  const params = historyQueryFilters();
  params.set('limit', String(NEWS_PAGE_SIZE));
  params.set('offset', String((page - 1) * NEWS_PAGE_SIZE));
  try {
    const response=await fetch('/api/news/history?'+params,{signal:controller.signal,cache:'no-store'});const data=await response.json();
    if(!response.ok)throw Error(data.error?.message||'Archive unavailable');if(serial!==historySerial)return;
    historySnapshot=data.as_of;historyPage=page;historyTotal=data.total;
    $('history-list').replaceChildren();
    const selected=$('history-source').value;const options=[element('option','','All publishers')];options[0].value='all';
    for(const source of data.publishers){const option=element('option','',source.name);option.value=source.id;options.push(option);}
    $('history-source').replaceChildren(...options);if(options.some(option=>option.value===selected))$('history-source').value=selected;
    for(const item of data.items){
      const card=element('article','news-card');const meta=element('div','news-meta');meta.append(element('span','tag',item.region),element('span','',item.source),publicationTimestamp(item.published_at, item));
      const heading=element('h3');heading.append(link(item.url,item.headline));card.append(meta,heading,element('p','story-summary',item.summary||'No brief was supplied when this headline was collected. Read the original article for details.'));
      const details=element('details','history-record');details.append(element('summary','','Record details'),element('p','','Published: '+(item.published_at?formatTime(item.published_at,'Asia/Kolkata',true):'Not supplied by publisher')),element('p','','First collected: '+formatTime(item.collected_at,'Asia/Kolkata',true)));card.append(details);if(globalThis.News69Saved)card.append(globalThis.News69Saved.actions(item, {shareOriginal: true}));$('history-list').append(card);
    }
    if(!data.items.length)empty($('history-list'),'No matching archived headlines','Try another date, publisher or keyword. The archive fills as feeds are checked.');
    $('history-count').textContent=(data.items.length?'Showing '+((page-1)*NEWS_PAGE_SIZE+1)+'–'+((page-1)*NEWS_PAGE_SIZE+data.items.length)+' of '+data.total:'0')+' archived headlines · newest first · IST';
    $('history-pagination').hidden=!data.total;$('history-page-label').textContent='Page '+page+' of '+Math.max(1,Math.ceil(data.total/NEWS_PAGE_SIZE))+' · 7 stories per page';$('history-notice').textContent='Seven-day archive · collected publisher briefs · full articles are not stored.';
  } catch(error) {
    if(serial!==historySerial)return;
    $('history-notice').textContent=error.name==='AbortError'?'History check timed out. Please retry.':'Could not load history. Please retry or adjust your filters.';
    if(page===1)empty($('history-list'),'History temporarily unavailable','Latest News remains available.',()=>loadHistory());
  } finally {clearTimeout(timer);if(serial===historySerial){historyBusy=false;renderHistoryPageNumbers();state.lastPoll.history=Date.now();$('refresh-history').disabled=false;$('history-previous').disabled=historyPage<=1;$('history-next').disabled=historyPage*NEWS_PAGE_SIZE>=historyTotal;$('history-list').setAttribute('aria-busy','false');}}
}
for(const id of ['history-from','history-to']) {$(id).min=istDay(-7);$(id).max=istDay();$(id).addEventListener('change',()=>{historyRangeHighlight();loadHistory();});}
function historyRangeHighlight(){for(const button of document.querySelectorAll('[data-history-range]')){button.classList.remove('active');button.setAttribute('aria-pressed','false');}}
for(const button of document.querySelectorAll('[data-history-range]'))button.addEventListener('click',()=>{historyRange(button.dataset.historyRange);loadHistory();});
for(const id of ['history-source','history-region'])$(id).addEventListener('change',()=>loadHistory());
$('history-search').addEventListener('input',()=>{clearTimeout(historySearchTimer);historySearchTimer=setTimeout(()=>loadHistory(),300);});
$('refresh-history').addEventListener('click',()=>loadHistory());for(const [id,step] of [['history-previous',-1],['history-next',1]])$(id).addEventListener('click',async()=>{await loadHistory(historyPage+step,true);$('history-count').scrollIntoView({block:'start'});});
$('source-history').addEventListener('click',showNewsHistory);
$('history-reset').addEventListener('click',()=>{clearTimeout(historySearchTimer);historyRange('week');$('history-source').value='all';$('history-region').value='All';$('history-search').value='';loadHistory();});








const historyEmailButton = $('history-email-open');
if (historyEmailButton) {
  const dialog = $('history-email-dialog');
  const summary = $('history-email-summary');
  const message = $('history-email-message');
  const send = $('history-email-send');
  const format = $('history-email-format');
  const formatField = $('history-email-format-field');
  const result = $('history-email-result');
  const address = $('history-email-address');
  const addressField = $('history-email-address-field');
  const code = $('history-email-code');
  const codeField = $('history-email-code-field');
  const requestCode = $('history-email-code-request');
  const remember = $('history-email-remember');
  const forget = $('history-email-forget');
  let preview = null;
  let awaitingCode = false;
  let codeRetryAt = 0;
  let recoveryTimer;

  async function emailRequest(path, body) {
    const options = body ? {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-CSRF-Token': preview.csrf},
      body: JSON.stringify({confirmation: preview.confirmation, ...body}),
    } : {};
    const response = await fetch('/api/email/history/' + path, {cache: 'no-store', ...options});
    const data = await response.json();
    if (!response.ok) {
      const error = new Error(data.error?.message || 'News History email is unavailable.');
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function allowNewPreview() {
    awaitingCode = false;
    preview = null;
    codeField.hidden = true;
    send.disabled = true;
    address.disabled = false;
    requestCode.hidden = false;
    requestCode.disabled = false;
    requestCode.textContent = 'Start a new email preview';
    message.textContent = 'The verification window has ended. Start a new preview to request another code.';
  }

  async function openPreview() {
    clearTimeout(recoveryTimer);
    awaitingCode = false;
    requestCode.hidden = false;
    requestCode.textContent = 'Send verification code';
    historyEmailButton.disabled = true;
    result.hidden = true;
    preview = null;
    send.disabled = true;
    format.disabled = false;
    formatField.hidden = true;
    addressField.hidden = true;
    codeField.hidden = true;
    remember.checked = false;
    forget.hidden = true;
    address.disabled = false;
    requestCode.disabled = false;
    code.value = '';
    summary.textContent = 'Counting matching headlines…';
    message.textContent = '';
    try {
      const filters = historyQueryFilters();
      preview = await emailRequest('preview?' + filters);
      const dates = [filters.get('from'), filters.get('to')].filter(Boolean);
      const range = dates.length === 2 && dates[0] !== dates[1]
        ? dates.join(' to ')
        : dates[0] || 'Last 7 days';
      const count = new Intl.NumberFormat().format(preview.count);
      summary.textContent = range + ' · ' + count + ' headlines across all matching pages. ';
      formatField.hidden = false;
      if (preview.recipient) {
        summary.textContent += 'Send the attachment to ' + preview.recipient + '.';
        send.textContent = 'Send email';
        send.disabled = false;
        forget.hidden = !preview.remembered;
      } else {
        summary.textContent += 'Verify your email address to receive the attachment.';
        send.textContent = 'Verify and send';
        addressField.hidden = false;
        if (dialog.open) address.focus();
      }
    } catch (error) {
      message.textContent = error.message;
    } finally {
      historyEmailButton.disabled = false;
    }
  }

  historyEmailButton.addEventListener('click', () => {
    dialog.showModal();
    if (!awaitingCode || Date.now() >= codeRetryAt) openPreview();
  });

  forget.addEventListener('click', async () => {
    if (!preview?.remembered) return;
    forget.disabled = true;
    send.disabled = true;
    historyEmailButton.disabled = true;
    try {
      await emailRequest('forget', {});
      await openPreview();
    } catch (error) {
      message.textContent = error.message;
      send.disabled = false;
    } finally {
      forget.disabled = false;
      historyEmailButton.disabled = false;
    }
  });

  requestCode.addEventListener('click', async () => {
    if (!preview) return openPreview();
    if (awaitingCode || !address.reportValidity()) return;
    requestCode.disabled = true;
    address.disabled = true;
    historyEmailButton.disabled = true;
    message.textContent = 'Requesting your verification code…';
    try {
      const response = await emailRequest('code', {email: address.value.trim()});
      awaitingCode = true;
      const retryDelay = (response.retry_after || 600) * 1000;
      codeRetryAt = Date.now() + retryDelay;
      recoveryTimer = setTimeout(allowNewPreview, retryDelay);
      message.textContent = response.message;
      requestCode.hidden = true;
      codeField.hidden = false;
      send.disabled = false;
      if (dialog.open) code.focus();
    } catch (error) {
      address.disabled = false;
      requestCode.disabled = false;
      if (error.status === 410) allowNewPreview();
      else message.textContent = error.message;
    } finally {
      historyEmailButton.disabled = false;
    }
  });

  send.addEventListener('click', async () => {
    if (!preview || (!preview.recipient && (!awaitingCode || !code.reportValidity()))) return;
    send.disabled = true;
    forget.disabled = true;
    historyEmailButton.disabled = true;
    format.disabled = true;
    clearTimeout(recoveryTimer);
    message.textContent = 'Preparing the archive attachment…';
    let queued = false;
    try {
      let job = await emailRequest('send', {code: code.value, format: format.value, remember: remember.checked});
      queued = true;
      for (let retry = 0; job.state === 'preparing' && retry < 30; retry++) {
        await new Promise(resolve => setTimeout(resolve, 4000));
        job = await emailRequest('status/' + job.id);
      }
      result.textContent = job.state === 'preparing'
        ? 'The email is still being prepared. Check your inbox before sending again.'
        : job.message;
    } catch (error) {
      if (!queued && error.status === 410 && preview?.remembered) {
        await openPreview();
        if (preview?.remembered) message.textContent = 'The previous preview expired. Review the details and send again.';
        return;
      }
      if (!queued && error.status === 410 && awaitingCode) {
        allowNewPreview();
        format.disabled = false;
        historyEmailButton.disabled = false;
        return;
      }
      if (!queued && [400, 429].includes(error.status)) {
        if (awaitingCode) recoveryTimer = setTimeout(allowNewPreview, Math.max(0, codeRetryAt - Date.now()));
        message.textContent = error.message;
        send.disabled = false;
        format.disabled = false;
        historyEmailButton.disabled = false;
        return;
      }
      result.textContent = error.status === 410 ? error.message : error.message + ' Check your inbox before sending again.';
    } finally {
      forget.disabled = false;
    }
    preview = null;
    awaitingCode = false;
    requestCode.hidden = false;
    address.value = '';
    format.disabled = false;
    formatField.hidden = true;
    code.value = '';
    addressField.hidden = true;
    codeField.hidden = true;
    forget.hidden = true;
    message.textContent = result.textContent;
    result.hidden = false;
    historyEmailButton.disabled = false;
  });
}

// The saved stories are already rendered; viewing an alert needs no network call.
document.addEventListener('news69:view-alert', () => {
  if (historyView) leaveNewsHistory();
  if ($('panel-news').hidden) $('tab-news').click();
  goToNewsPage(1);
  $('news-title').setAttribute('tabindex', '-1');
  $('news-title').focus({preventScroll:true});
  $('news-title').scrollIntoView({block:'start', behavior:'auto'});
});

$('news-latest').addEventListener('click', () => goToNewsPage(1));

// Resolve the initial tab after all panel state and handlers have been initialized.
function normalizeLegacyTab(tab) {
  if (tab.dataset.fragment === location.hash && (tab.dataset.title || location.pathname !== '/')) {
    history.replaceState(history.state, '', tab.pathname + location.search + tab.hash);
  }
}
function restoreDashboardTab() {
  const tab = tabFromLocation();
  normalizeLegacyTab(tab);
  if (tab.getAttribute('aria-selected') !== 'true') activateTab(tab, { updateUrl: false });
}
window.addEventListener('popstate', restoreDashboardTab);
window.addEventListener('hashchange', () => {
  restoreDashboardTab();
  if (location.hash.startsWith('#story=')) {
    if (historyView) leaveNewsHistory();
    ++newsNavigation;
    readStoryLink();
    refreshNews(true);
  } else {
    revealedStoryId = null;
    $('news-story-status').replaceChildren();
  }
});
const initialDashboardTab = tabFromLocation();
normalizeLegacyTab(initialDashboardTab);
readStoryLink();
if (initialDashboardTab.getAttribute('aria-selected') !== 'true') {
  activateTab(initialDashboardTab, { updateUrl: false, load: false });
}
refreshAll();



(() => {
  if (location.hostname === 'news69-timers-preview.kommasvjc.workers.dev') {
    document.documentElement.classList.add('timer-preview');
    const previewStyle = document.createElement('style');
    previewStyle.textContent = '#refresh,#refresh-news,#refresh-history,#refresh-weekly{display:none!important}';
    document.head.append(previewStyle);
  }
  window.news69ScheduledSnapshots = true;
  const scopes = { news: 'news', markets: 'markets', assets: 'commodities', horizon: 'events', weekly: 'weekly', telegram: 'telegram' };
  const timers = {};
  const loaded = {};
  const inFlight = new Set();
  let status = null, offset = 0, checking = false, unavailable = false;
  let nextNewsReload = 0, nextEarlyScheduleCheck = 0;
  const defaultIntervals = { news: 300, markets: 300, commodities: 300, events: 3600, weekly: 21600, telegram: 300 };
  const istOffset = 19800000;
  const style = document.createElement('style');
  style.textContent = '.shared-timer{grid-column:1/-1;align-self:start;min-height:0!important;height:auto!important;width:max-content;max-width:100%;box-sizing:border-box;display:flex;align-items:center;padding:5px 9px;margin:0 0 10px;border:1px solid var(--border,#344150);border-radius:999px;font-size:11px;line-height:1.25;font-variant-numeric:tabular-nums;background:var(--card,#14202b);color:var(--text,#e7eef5)}.shared-timer strong{font-size:11px;font-weight:600}#refresh-countdown{display:none!important}@media(max-width:600px){.shared-timer{padding:4px 8px;margin-bottom:8px;font-size:10px}.shared-timer strong{font-size:10px}}';
  document.head.append(style);
  for (const [panel, scope] of Object.entries(scopes)) {
    const host = document.getElementById('panel-' + panel);
    if (!host) continue;
    let countdown = panel === 'telegram' ? $('telegram-schedule-timer') : null;
    if (panel !== 'news' && panel !== 'telegram') {
      const box = document.createElement('div');
      box.className = 'shared-timer';
      box.setAttribute('aria-label', 'Collection status in India Standard Time');
      countdown = document.createElement('strong');
      box.append(countdown);
      host.prepend(box);
    }
    const saved = element('small', 'collection-success');
    const box = countdown?.parentElement || $('cron-news-countdown');
    box.append(saved);
    timers[panel] = { scope, countdown, saved };
  }
  async function reload(panel, data) {
    if (inFlight.has(panel)) return;
    inFlight.add(panel);
    try {
      if (panel === 'news') {
        if (Date.now() < nextNewsReload) return;
        nextNewsReload = Date.now() + 10000;
        await refreshNews(false, true);
        const snapshot = state.news;
        const refreshedAt = Date.parse(snapshot?.updated_at);
        const queuedAt = Date.parse(data.queued_at);
        const finished = ['ok', 'degraded'].includes(data.status);
        if (!Number.isFinite(refreshedAt) || snapshot.browser_cached || snapshot.archive_fallback || snapshot.refreshing ||
            (finished && Number.isFinite(queuedAt) && refreshedAt < queuedAt)) return;
      } else if (panel === 'markets' || panel === 'assets') await refreshQuotes();
      else if (panel === 'horizon') await refreshEvents();
      else if (panel === 'weekly') await refreshWeekly();
      else if (panel === 'telegram') {
        if (telegramImporting || telegramPending) return;
        await refreshTelegram(true);
      }
      loaded[panel] = data.last_success_at;
    } finally { inFlight.delete(panel); }
  }
  function draw() {
    const now = Date.now() + offset;
    for (const [panel, view] of Object.entries(timers)) {
      const data = status?.datasets?.[view.scope];
      const interval = (Number(data?.interval_seconds || siteConfig.collection_intervals?.[view.scope]) ||
        defaultIntervals[view.scope]) * 1000;
      const nextBoundary = Math.floor((now + istOffset) / interval) * interval + interval - istOffset;
      const nextAt = Date.parse(data?.next_at);
      const target = nextAt > now ? nextAt : nextBoundary;
      const seconds = Math.max(0, Math.ceil((target - now) / 1000));
      const hours = Math.floor(seconds / 3600), mins = Math.floor(seconds % 3600 / 60), secs = seconds % 60;
      const countdown = (hours ? String(hours).padStart(2,'0') + ':' : '') + String(mins).padStart(2,'0') + ':' + String(secs).padStart(2,'0');
      const pending = data && ['queued', 'running'].includes(data.status);
      const overdue = data && (now >= nextAt || data.boundary < nextBoundary - interval);
      const label = !navigator.onLine ? 'Offline' : unavailable ? 'Schedule unavailable' :
        !data ? 'Checking schedule' : data.status === 'paused' ? 'Paused' :
        data.status === 'running' ? 'Updating' : data.status === 'queued' ? 'Queued' :
        overdue ? 'Waiting for collection' : data.status === 'failed' ? 'Refresh failed' :
        data.status === 'degraded' ? 'Partial update' : '';
      const next = !label || label === 'Partial update' || label === 'Refresh failed';
      const time = data?.last_success_at;
      view.saved.textContent = time ? 'Last success ' + formatTime(time, 'Asia/Kolkata', true) :
        data ? 'No successful update yet' : '';
      view.saved.title = Number.isFinite(nextAt) ? 'Scheduled for ' + formatTime(data.next_at, 'Asia/Kolkata', true) : '';
      if (view.countdown) {
        view.countdown.textContent = [label, next ? 'Next check in ' + countdown : ''].filter(Boolean).join(' · ');
      } else {
        $('cron-news-title').textContent = label || 'Next check in';
        $('cron-news-clock').textContent = next ? countdown : '';
        $('cron-news-seconds').textContent = pending ? '…' : '↻';
        $('cron-news-ring').style.setProperty('--cron-progress', (next ? Math.min(100,seconds * 1000 / interval * 100) : 0) + '%');
      }
      if (!data) continue;
      const active = !document.getElementById('panel-' + panel).hidden;
      if (!active || document.hidden || (panel === 'news' && historyView)) continue;
      const newerSnapshot = panel === 'news' && Number.isFinite(Date.parse(data.snapshot_version)) &&
        (!state.news?.cache?.updated_at || Date.parse(data.snapshot_version) > Date.parse(state.news.cache.updated_at));
      if (newerSnapshot || (data.last_success_at && loaded[panel] !== data.last_success_at)) reload(panel, data).catch(() => {});
      if (Date.now() >= nextEarlyScheduleCheck && navigator.onLine && !unavailable &&
          data.status !== 'paused' && (pending || overdue) && now - (nextBoundary - interval) <= 90000) check();
    }
  }
  async function check() {
    if (checking || document.hidden) return;
    checking = true;
    nextEarlyScheduleCheck = Date.now() + 10000;
    try {
      const response = await fetch('/api/schedule', { cache: 'no-store', signal: AbortSignal.timeout(12000) });
      if (!response.ok) throw new Error('Schedule unavailable');
      const body = await response.json();
      if (!body.datasets || !Number.isFinite(Date.parse(body.server_time))) throw new Error('Invalid schedule');
      status = body;
      offset = Date.parse(status.server_time) - Date.now();
      unavailable = false;
    } catch { unavailable = true; }
    finally { checking = false; draw(); }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  window.addEventListener('online', check);
  draw();
  setInterval(draw, 1000); setInterval(check, 60000); check();
})();
