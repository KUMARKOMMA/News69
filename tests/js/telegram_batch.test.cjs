const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const moduleSource = fs.readFileSync('netlify/functions/lib/publishing.mjs', 'utf8')
  .replace(/^import .*;$/gm, '')
  .replace(/^export /gm, '');
const windowStart = 30_000_000_000;
const minute = windowStart / 60_000;

function fixture(send = () => ({ok: true, result: {message_id: 1}}), status = 200) {
  const channel = 'news69k';
  const secondary = {
    config: {channel, revision: 2, enabled: true, interval_minutes: 0},
    next_send_at: 0,
    jobs: Array.from({length: 52}, (_, id) => ({
      id, channel, status: 'pending', due_at: 0, created_at: id === 0 ? 0 : 500,
      revision: 2, chat_id: -10012345, attempts: 0, buttons: [],
    })),
  };
  const state = {primary: {config: {enabled: false}}, secondary};
  const sentAt = [];
  let now = windowStart;
  const skip = Symbol('skip');
  const ctx = vm.createContext({
    process: {env: {
      NEWS69_PUBLISH_ENABLED: 'true', NEWS69_TELEGRAM_BOT_TOKEN: 'fixture',
      NEWS69_RUNTIME_CONTEXT: 'production', NEWS69_DELIVERY_CUTOVER_READY: 'true',
    }},
    Date: {now: () => now},
    SKIP_WRITE: skip,
    structuredClone,
    AbortSignal,
    fetch: async () => {
      sentAt.push(now);
      return {ok: status === 200, status, json: async () => send(sentAt.length)};
    },
    mutateJSON: async (_key, _initial, change) => {
      const result = change(state);
      return result === skip ? null : result;
    },
    lease: async () => async () => {},
    mayHavePublishingWork: async () => true,
    sleep: async ms => {now += ms;},
  });
  const run = vm.runInContext(moduleSource + '\nrunPublishing', ctx);
  return {
    secondary, sentAt,
    runMinute: (offset, options = {}, delay = 23_000) => {
      now = windowStart + offset * 60_000 + delay;
      return run({notBefore: 100, bulkMinute: minute + offset, ...options});
    },
  };
}

test('caps each minute and the full five-minute window without repeating a slot', async () => {
  const f = fixture();
  assert.equal((await f.runMinute(0, {bulkMinute: null, skipBulk: true})).processed, 0);
  for (const offset of [1, 2, 3, 4]) {
    assert.equal((await f.runMinute(offset)).processed, 10);
    assert.equal((await f.runMinute(offset)).processed, 0);
  }
  assert.equal(f.sentAt.length, 40);
  assert.ok(f.sentAt.slice(1).every((t, i) => t - f.sentAt[i] >= 1600));
  assert.equal(f.secondary.jobs[0].status, 'pending');
  assert.equal(f.secondary.jobs.filter(job => job.status === 'sent').length, 40);
});

test('counts a legacy send in the same window during the schedule transition', async () => {
  const f = fixture();
  assert.equal((await f.runMinute(0, {bulkMinute: null})).processed, 1);
  for (const offset of [1, 2, 3, 4]) await f.runMinute(offset);
  assert.equal(f.sentAt.length, 40);
});

test('honors Telegram backoff and releases posts that never reached the API', async () => {
  const f = fixture(attempt => attempt === 2
    ? {ok: false, error_code: 429, parameters: {retry_after: 65}}
    : {ok: true, result: {message_id: attempt}});
  assert.equal((await f.runMinute(1)).processed, 2);
  assert.equal(f.secondary.jobs[2].status, 'pending');
  assert.equal(f.secondary.jobs[2].attempts, 1);
  assert.equal(f.secondary.jobs[3].status, 'pending');
  assert.equal(f.secondary.jobs[3].attempts, 0);
  assert.equal((await f.runMinute(2)).processed, 0);
  assert.equal((await f.runMinute(3)).processed, 10);
});

test('keeps an explicitly configured slower interval on the standard delivery path', async () => {
  const f = fixture();
  f.secondary.config.interval_minutes = 15;
  assert.equal((await f.runMinute(0, {bulkMinute: null, skipBulk: true})).processed, 1);
  assert.equal((await f.runMinute(1)).processed, 0);
});

test('uses a late dispatch, without carrying the last batch into the next window', async () => {
  const f = fixture();
  assert.equal((await f.runMinute(1, {}, 48_000)).processed, 10);
  assert.equal((await f.runMinute(4, {}, 56_000)).processed, 3);
  assert.equal(f.secondary.jobs.filter(job => job.status === 'sending').length, 0);
  assert.ok(f.sentAt.at(-1) < windowStart + 5 * 60_000);
});

test('the next send starts only after the prior receipt is durable', async () => {
  let snapshot;
  const f = fixture(attempt => {
    if (attempt === 2) {
      snapshot = structuredClone(f.secondary.jobs.slice(1,4));
      return {ok:true, result:null};
    }
    return {ok:true, result:{message_id:111}};
  });
  assert.equal((await f.runMinute(1, {maxPosts:3})).processed, 2);
  assert.equal(snapshot[0].message_id,111);
  assert.deepEqual(snapshot.map(job => job.status),['sent','sending','pending']);
  assert.equal(f.secondary.jobs[2].status,'uncertain');
  assert.equal(f.secondary.jobs[3].attempts,0);
  assert.equal((await f.runMinute(2, {maxPosts:3})).processed,3);
  assert.equal(f.secondary.jobs[2].attempts,1);
  assert.equal(f.secondary.jobs[3].status,'sent');
});

test('a conflicting rate-limit response from a failed gateway is never retried', async () => {
  const f = fixture(() => ({ok:false, error_code:429, parameters:{retry_after:1}}),502);
  assert.equal((await f.runMinute(1, {maxPosts:3})).processed,1);
  assert.equal(f.secondary.jobs[1].status,'uncertain');
  assert.equal(f.secondary.jobs[2].attempts,0);
  await f.runMinute(2, {maxPosts:3});
  assert.equal(f.secondary.jobs[1].attempts,1);
});

test('interrupted reservation remains uncertain and never claims its neighbours', async () => {
  const f = fixture();
  Object.assign(f.secondary.jobs[1],{status:'sending', claimed_at:windowStart-120000, attempts:1});
  await f.runMinute(1,{maxPosts:3});
  assert.equal(f.sentAt.length,3);
  assert.equal(f.secondary.jobs[1].status,'uncertain');
  assert.equal(f.secondary.jobs[1].attempts,1);
  assert.equal(f.secondary.jobs[5].attempts,0);
  assert.equal(f.secondary.jobs.filter(job=>job.status==='sending').length,0);
});
