const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

async function fixture() {
  const rows = new Map(), writes = [], calls = [];
  const context = vm.createContext({ Buffer, Request, Response, Date, URL, console, structuredClone, process: { env: {} } });
  const backend = {
    get: key => rows.get(key)?.data,
    getWithMetadata: key => rows.get(key),
    setJSON(key, value, options = {}) {
      const old = rows.get(key);
      if ((options.onlyIfNew && old) || (options.onlyIfMatch && old?.etag !== options.onlyIfMatch)) return { modified: false };
      rows.set(key, { data: structuredClone(value), etag: String(Number(old?.etag || 0) + 1) });
      writes.push(key);
      return { modified: true };
    },
    delete: key => rows.delete(key),
  };
  const record = (name, result) => (...args) => { calls.push([name, ...args]); return result; };
  const noop = () => {};
  const mocks = {
    '@netlify/blobs': { getStore: () => backend },
    'fast-xml-parser': { XMLParser: class {} },
    'feed-fetch.mjs': { fetchFeed: url => { calls.push(['feed', url]); throw Error('Simulated outage'); } },
    'publishing.mjs': { enqueuePublishing: record('publish'), runPublishing: record('runPublishing') },
    'telegram.mjs': { managedTelegramSnapshot: noop, syncPublicTelegramImports: record('sync', { imported: 0 }) },
    'market.mjs': { getQuotes: record('quotes', { status: 'ok' }), getWeekly: record('weekly') },
    'events.mjs': { getEvents: record('events') },
    'email.mjs': { runEmail: record('email') },
    'data-refresh-background.mjs': { runBackground: record('background') },
    'admin-links.mjs': { adminLinks: noop }, 'admin-passkeys.mjs': { adminPasskeyStore: noop },
  };
  for (const name of ['api', 'admin', 'poch-login', 'password-login', 'email-public']) mocks[name + '.mjs'] = { default: noop };
  const modules = new Map();
  function load(id) {
    id = id.replace('cloudflare/.generated/functions/', 'netlify/functions/');
    if (id.endsWith('/lib/background.mjs')) id = path.resolve('cloudflare/background.mjs');
    // prepare.mjs places these imports beside the shared functions at build time.
    if (id.endsWith('cloudflare/atomic.mjs') || id.endsWith('cloudflare/store.mjs')) id = path.resolve('netlify/functions/lib', path.basename(id));
    if (modules.has(id)) return modules.get(id);
    const values = mocks[id] || mocks[path.basename(id)] || (id.startsWith('node:') && require(id));
    const mod = values ? new vm.SyntheticModule(Object.keys(values), function () {
      for (const [key, value] of Object.entries(values)) this.setExport(key, value);
    }, { context, identifier: id }) : new vm.SourceTextModule(readFileSync(id, 'utf8'), { context, identifier: id });
    modules.set(id, mod);
    return mod;
  }
  async function entry(file) {
    const mod = load(path.resolve(file));
    if (mod.status === 'unlinked') await mod.link((spec, parent) => load(spec.startsWith('.') ? path.resolve(path.dirname(parent.identifier), spec) : spec));
    if (mod.status === 'linked') await mod.evaluate();
    return mod.namespace;
  }
  return { rows, writes, calls, backend, entry };
}

test('an empty queue makes zero writes and a populated queue still claims once', async () => {
  const { writes, entry } = await fixture();
  const queue = await entry('cloudflare/background.mjs');
  assert.equal(await queue.takeNextBackgroundJob(), null);
  assert.equal(writes.length, 0);
  await queue.triggerBackground(null, ['markets']);
  const jobs = await Promise.all([queue.takeNextBackgroundJob(), queue.takeNextBackgroundJob()]);
  assert.equal(jobs.filter(Boolean).length, 1);
  const before = writes.length;
  assert.equal(await queue.takeNextBackgroundJob(), null);
  assert.equal(writes.length, before);
});

test('a global lock cancels previously queued feed jobs and the standalone X import', async () => {
  const { backend, calls, entry } = await fixture();
  const queue = await entry('cloudflare/background.mjs');
  const { default: worker } = await entry('cloudflare/worker.mjs');
  await queue.triggerBackground(null, ['events', 'markets']);
  backend.setJSON('admin:state', { settings: { tab_access: { global: true } } });
  await worker.scheduled({ scheduledTime: Date.now() }, {});
  assert.deepEqual(calls.map(call => call[0]), ['email']);
  assert.equal(await queue.takeNextBackgroundJob(), null);
});

test('individual tab locks preserve an enabled market collector and pause X', async () => {
  const { backend, calls, entry } = await fixture();
  const { default: worker } = await entry('cloudflare/worker.mjs');
  backend.setJSON('admin:state', { settings: { tab_access: { tabs: {
    news: false, assets: false, horizon: false, telegram: false, weekly: false, markets: true,
  } } } });
  await worker.scheduled({ scheduledTime: Date.now() }, {});
  assert.deepEqual(calls.map(call => call.slice(0, 2)), [['email'], ['quotes', 'markets']]);
  assert.equal(backend.get('snapshot:schedule:markets').status, 'ok');
  for (const name of ['news', 'commodities', 'events', 'weekly', 'telegram']) assert.equal(backend.get('snapshot:schedule:' + name), undefined);
});

test('failed feeds retain only their own recent data and do not advance last success', async () => {
  const { backend, calls, entry } = await fixture();
  const { collectNews } = await entry('netlify/functions/lib/news.mjs');
  const recent = new Date(Date.now() - 60000).toISOString();
  const old = new Date(Date.now() - 25 * 3600000).toISOString();
  const sources = ['a', 'b'].map(id => ({ id, name: id, url: 'https://' + id + '.invalid/feed' }));
  backend.setJSON('admin:state', { sources });
  backend.setJSON('news:current', { updated_at: recent, status: 'ok', items: sources.map(s => ({ source_id: s.id })),
    sources: [{ id: 'a', status: 'ok', last_success_at: recent }, { id: 'b', status: 'unavailable', last_success_at: old }] });
  const result = await collectNews();
  assert.equal(result.status, 'degraded');
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].source_id, 'a');
  assert.equal(result.updated_at, recent);
  assert.ok(result.sources.every(s => s.status === 'unavailable' && s.consecutive_failures === 1));
  assert.equal(backend.get('news:current').sources[1].last_success_at, old);
  assert.equal((await collectNews()).sources[0].consecutive_failures, 2);
  assert.deepEqual(calls.map(call => call[0]), ['feed', 'feed', 'feed', 'feed']);
});

test('IST boundaries, five-minute input steps, pauses and freshness', async () => {
  const { entry, backend } = await fixture();
  const schedule = await entry('cloudflare/schedules.mjs');
  const values = {news:300, markets:300, commodities:900, events:10800, weekly:43200, telegram:300};
  assert.throws(() => schedule.validateIntervals({...values, markets:420}), /five-minute/);
  assert.equal(schedule.validateIntervals(values).weekly, 43200);
  const now = Date.parse('2026-12-22T06:28:00Z');
  backend.setJSON('admin:state', {settings:{collection_intervals:values,tab_access:{tabs:{telegram:false}}}});
  for (const key of Object.keys(values)) backend.setJSON('snapshot:schedule:'+key, {
    last_success_at:'2026-12-22T06:18:00Z', status:key === 'events' ? 'queued' : 'ok'
  });
  const {datasets,timezone} = await schedule.scheduleStatus(now);
  assert.equal(timezone,'Asia/Kolkata');
  for (const section of ['markets','commodities','events','weekly','news']) {
    assert.equal(datasets[section].next_at, '2026-12-22T06:30:00.000Z'); // 12 noon IST
  }
  assert.equal(datasets.telegram.status,'paused');
  assert.equal(datasets.telegram.next_at,null);
  assert.equal(datasets.events.status,'queued');
  assert.equal(datasets.events.age_seconds,600);
  assert.equal(datasets.markets.fresh,false);
  assert.equal(datasets.commodities.fresh,true);
});

test('extra queue slots drain a simultaneous five-tab burst without duplicate jobs', async () => {
  const { entry, backend, calls } = await fixture();
  const { default: worker } = await entry('cloudflare/worker.mjs');
  const start = Math.floor(Date.now()/300000)*300000;
  backend.setJSON('admin:state', {sources:[],settings:{collection_intervals:{
    news:300,markets:300,commodities:900,events:10800,weekly:43200,telegram:300
  }}});
  const options = {NEWS69_TELEGRAM_CRON_FROM:'2020-01-01T00:00:00.000Z'};
  const run = minute => worker.scheduled({scheduledTime:start+minute*60000,cron:'* * * * *'}, options);
  await run(0);
  assert.equal(backend.get('jobs:background-queue').length,4);
  assert.equal(calls.filter(([name])=>name==='quotes').length,0);
  await run(1);
  await run(2);
  await run(3);
  assert.equal(backend.get('jobs:background-queue').length,1);
  await run(4);
  assert.ok(calls.filter(([name,options]) => name==='runPublishing' && options.bulkMinute).every(([,options])=>options.maxPosts===3));
  assert.equal(backend.get('jobs:background-queue').length,0);
  assert.deepEqual(calls.filter(([name])=>name==='quotes').map(([,tab])=>tab),['markets','assets']);
  for(const name of ['events','weekly','sync','email']) assert.equal(calls.filter(call=>call[0]===name).length,1);
  assert.equal(calls.filter(call=>call[0]==='runPublishing').length,5);
  assert.equal(backend.get('snapshot:schedule:news').status,'failed');
});
