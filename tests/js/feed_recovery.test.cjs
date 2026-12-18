const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync('netlify/functions/lib/news.mjs', 'utf8')
  .replace(/^import .*;$/gm, '').replace(/^export /gm, '');
const google = 'https://news.google.com/rss/search?q=site%3Areuters.com%2Fbusiness+when%3A7d&hl=en-US';
const direct = 'https://www.moneycontrol.com/rss/marketreports.xml';
const sources = [
  { id: 'reuters', url: google, via_google: true },
  { id: 'moneycontrol', url: direct, fallback_url: google.replace('reuters', 'moneycontrol') },
  { id: 'other', url: google }
];

test('slow feeds recover without additional requests or stale status resets', async () => {
  let calls, errors;
  let old = {
    sources: sources.map(x => ({ id: x.id, consecutive_failures: 18, last_success_at: new Date().toISOString() })),
    items: sources.map(x => ({ source_id: x.id }))
  };
  const ctx = vm.createContext({
    XMLParser: class {}, DEFAULT_SOURCES: sources, URL, console,
    readJSON: async key => key === 'news:current' ? old : null,
    writeJSON: async () => {}, enqueuePublishing: async () => {},
    fetchFeed: async (...args) => {
      calls.push(args);
      const error = errors.shift();
      if (error) throw error;
      return 'rss';
    }
  });
  vm.runInContext(source + '\narchive = async () => {}; itemsFromXml = (_, s) => [{source_id:s.id}];', ctx);
  async function run(queue = []) {
    calls = [];
    errors = queue;
    return ctx.collectNews();
  }
  const http = new Error('Publisher returned HTTP 403');
  const timeout = new DOMException('slow', 'TimeoutError');
  const recovered = await run([null, http, null]);
  assert.equal(recovered.status, 'ok');
  assert.equal(calls.length, 4);
  assert.deepEqual(calls[0], [google.replace('7d','1d'), 12000]);
  assert.deepEqual(calls[1], [direct, 12000]);
  assert.deepEqual(calls[2], [google, undefined]);
  assert.match(calls[3][0], /1d/);
  assert.equal(recovered.sources[1].primary_failure, 'HTTP_403');
  const failed = await run([timeout, http, null, timeout]);
  assert.equal(failed.status, 'degraded');
  assert.equal(failed.sources[1].failure_reason, 'TimeoutError');
  assert.equal(failed.sources[1].primary_failure, 'HTTP_403');
  assert.equal(failed.items.filter(x => x.stale).length, 2);
  old = recovered;
  await run();
  assert.equal(calls.length, 3);
  assert.match(calls[0][0], /1d/);
  old.sources[0].consecutive_failures = 4;
  old.sources[0].last_success_at = '2020-01-01T00:00:00Z';
  const expired = await run([http]);
  assert.equal(calls[0][0], google);
  assert.equal(expired.items.some(x => x.source_id === 'reuters'), false);
});
