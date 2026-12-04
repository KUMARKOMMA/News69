const {readFileSync} = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');

test('weekly-only Worker briefs honor the weekly lock and resolve the same stored report', async () => {
  const item = {id: '0123456789abcdef0123'};
  const rows = new Map(), jobs = [];
  const {
    weeklySnapshotKey
  } = await import('../../netlify/functions/lib/weekly-key.mjs');
  assert.equal(weeklySnapshotKey(new Date('2026-12-06T18:29:00Z')), 'weekly:2026-11-23');
  assert.equal(weeklySnapshotKey(new Date('2026-12-06T18:30:00Z')), 'weekly:2026-11-30');
  const key = weeklySnapshotKey();
  rows.set(key, {status: 'ok', items: [item]});
  const access = {global: false, tabs: {news: false, weekly: true}};
  rows.set('admin:state', {settings: {tab_access: access}});
  const imports = {
    readJSON: async (key, fallback) => rows.get(key) ?? fallback, jsonResponse: (body, status = 200) => Response.json(body, {status}),
    createHash: crypto.createHash, DEFAULT_SETTINGS: {}, weeklySnapshotKey,
    triggerBackground: async (_request, tasks) => { jobs.push(...tasks); return true; }
  };
  const original = readFileSync('netlify/functions/api.mjs', 'utf8');
  const source = original.replace(/^import .*;\n/gm, '').replace('export default async', 'const handler = async');
  const context = vm.createContext({...imports, Request, Response, URL});
  vm.runInContext(source, context);
  const handler = vm.runInContext('handler', context);
  const route = 'https://example.test/api/news/' + item.id + '/summary';
  assert.equal((await handler(new Request(route), {})).status, 423);
  assert.equal((await handler(new Request(route + '?section=weekly'), {})).status, 202);
  assert.equal(jobs[0].snapshotKey, key);
  rows.set('article-summary:' + item.id, {generated_at: new Date().toISOString(), result: {status: 'ok', summary: 'Weekly brief'}});
  assert.equal((await (await handler(new Request(route + '?section=weekly'), {})).json()).summary, 'Weekly brief');
  access.tabs.weekly = false;
  assert.equal((await handler(new Request(route + '?section=weekly'), {})).status, 423);
});
