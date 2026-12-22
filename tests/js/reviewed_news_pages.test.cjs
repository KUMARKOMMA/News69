const {readFileSync} = require('node:fs');
const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const app = readFileSync('static/js/app.js', 'utf8');

function definition(from, to) {
  const start = app.indexOf(from), end = app.indexOf(to, start);
  assert.ok(start >= 0 && end > start);
  return app.slice(start, end);
}

function element() {
  return {children: [], handlers: {}, dataset: {}, setAttribute() {}, append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; }, addEventListener(event, fn) { this.handlers[event] = fn; }};
}

test('all 205 filtered stories are reachable, including direct navigation and rapid filter changes', async () => {
  const rows = Array.from({length: 205}, (_, i) => ({id: String(i + 1)}));
  const first = {items: rows.slice(0, 196), total: 205, updated_at: 'v1'};
  const state = {news: first, newsPage: 1, source: 'cnbc', region: 'India', sector: 'Banking', query: 'earnings'};
  const nodes = new Map(), requests = [];
  const $ = id => { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); };
  let wait, block = false;
  const scope = () => JSON.stringify([state.source, state.region, state.sector, state.query]);
  const context = vm.createContext({state, $, newsScope: scope, displayedNewsScope: scope(), historyView: false,
    URLSearchParams, location: {hash: ''}, setTimeout, clearTimeout, AbortController,
    scrollToNewsStart() {}, storyCard: row => row, watchArticleSummaries() {}, refreshNews() {},
    conditionalFeed: async path => {
      requests.push(new URL(path, 'https://example.test').searchParams);
      if (block) await new Promise(resolve => { wait = resolve; });
      return {response: {ok: true}, data: {items: rows.slice(196), total: 205, offset: 196, updated_at: 'v1'}};
    }});
  const run = src => vm.runInContext(src, context);
  run("const NEWS_PAGE_SIZE=7, NEWS_BATCH_SIZE=196; let newsNavigation=0, extraNewsBatch=null, revealedStoryId=null;");
  run(definition('function sharedStoryFromLocation()', 'function scrollToNewsStart()'));
  run(definition('function drawNews()', 'function renderEvents('));
  run(definition('function newsQuery()', 'function refreshNews('));
  await run('goToNewsPage(28)');
  assert.equal(requests.length, 0);
  await run('goToNewsPage(30)');
  assert.equal(requests.length, 1);
  assert.deepEqual(Object.fromEntries(requests[0]), {region: 'India', sector: 'Banking', source: 'cnbc',
    q: 'earnings', limit: '196', offset: '196'});
  assert.deepEqual($('news-list').children.map(row => row.id), ['204', '205']);
  assert.match($('news-count').textContent, /204–205 of 205/);
  assert.equal($('news-next').disabled, true);
  await run('goToNewsPage(29)');
  assert.deepEqual($('news-list').children.map(row => row.id), rows.slice(196, 203).map(row => row.id));
  await run('goToNewsPage(1)');
  assert.equal(requests.length, 1);
  block = true;
  run('extraNewsBatch=null');
  const pending = run('goToNewsPage(30)');
  state.source = 'reuters';
  wait();
  await pending;
  assert.equal(state.newsPage, 1);
});

test('archived stories share the validated publisher URL while Latest News shares its News69 card', async () => {
  const copied = [];
  const host = {hostname: 'news69.online', origin: 'https://news69.online'};
  const context = vm.createContext({URL, URLSearchParams, Date, localStorage: {getItem() { return null; }},
    document: {createElement: element, getElementById: element, querySelectorAll: () => [], querySelector: () => null},
    window: {location: host, addEventListener() {}}, navigator: {clipboard: {writeText: url => copied.push(url)}},
    setTimeout() {}, clearTimeout() {}});
  vm.runInContext(readFileSync('static/js/saved_news.js', 'utf8'), context);
  const item = {id: 'archived', headline: 'A headline', source: 'Publisher', url: 'https://example.test/archived'};
  await context.News69Saved.actions(item, {shareOriginal: true}).children[1].handlers.click();
  await context.News69Saved.actions(item).children[1].handlers.click();
  assert.deepEqual(copied, [item.url, host.origin + '/#story=archived']);
});
