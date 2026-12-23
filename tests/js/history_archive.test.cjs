const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

function fixture() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(fs.readFileSync(path.join(__dirname, "../../cloudflare/schema.sql"), "utf8"));
  function adapt(statement, args) {
    return {
      bind: (...params) => adapt(statement, params),
      all: async () => ({ results: statement.all(...args) }),
      first: async () => statement.get(...args),
      run: async () => ({ meta: { changes: statement.run(...args).changes } }),
    };
  }
  const db = {
    prepare: sql => adapt(sqlite.prepare(sql), []),
    batch: statements => Promise.all(statements.map(s => s.run())),
  };
  return { db, sqlite };
}

test("a multi-megabyte day stays readable with mixed storage, retries, rollback and bounded backfill", async () => {
  const { d1History } = await import("../../cloudflare/d1-history.mjs");
  const { archiveStatement } = await import("../../scripts/archive_shards.mjs");
  const { sqlite, db } = fixture();
  const day = "2026-12-01", dayKey = "history:" + day;
  const rows = Array.from({length: 410}, (_, i) => ({ key: "id-" + i, headline: "Test headline " + i, summary: "€".repeat(2000) }));
  const legacy = rows.slice(0, 120);
  const json = JSON.stringify(legacy);
  sqlite.prepare("INSERT INTO news69_state(key,value) VALUES (?,?)").run(dayKey,json);
  const staged = d1History(db, true), disabled = d1History(db, false);
  assert.equal(await disabled.writeHistoryShards(dayKey, rows, false), false);
  for (const offset of [0, 0, 50, 100, 150]) sqlite.exec(archiveStatement("copy", day, offset));
  const verified = sqlite.prepare(archiveStatement("verify", day)).get();
  assert.deepEqual({...verified}, {original_present:1, original_count:120, copied_count:120, missing_or_different:0, extra_or_different:0});
  assert.deepEqual(await staged.readHistoryDay(dayKey), legacy);
  // Overlapping concurrent collector batches compete for the latest chunk.
  await Promise.all([
    staged.writeHistoryShards(dayKey, rows.slice(118, 270), false),
    staged.writeHistoryShards(dayKey, rows.slice(268), false),
  ]);
  const imported = { ...rows[200], headline: "Imported correction" };
  await staged.writeHistoryShards(dayKey, [imported], true);
  const sum = () => sqlite.prepare("SELECT sum(version) AS n FROM news69_state").get().n;
  const beforeRetry = sum();
  await staged.writeHistoryShards(dayKey, [imported], true);
  assert.equal(sum(), beforeRetry);
  assert.equal(sqlite.prepare("SELECT value FROM news69_state WHERE key=?").get(dayKey).value, json);
  const all = await disabled.readHistoryDay(dayKey);
  assert.equal(all.length, rows.length);
  assert.equal(all.find(row => row.key === imported.key).headline, imported.headline);
  assert.ok(Buffer.byteLength(JSON.stringify(all)) > 2_000_000);
  const chunks = sqlite.prepare("SELECT value FROM news69_state WHERE key LIKE 'history-part:%:w:%'").all();
  assert.ok(chunks.length < 15 && chunks.length > 1);
  assert.ok(chunks.every(chunk => Buffer.byteLength(chunk.value) <= 256_000));
  assert.deepEqual((await staged.findHistoryArticleKeys([dayKey], ["id-0","id-300","absent"])).sort(), ["id-0","id-300"]);
  await staged.deleteHistoryDay(dayKey);
  assert.deepEqual(await staged.readHistoryDay(dayKey), []);
  sqlite.close();
});

test("frozen history keeps its oldest story through midnight and the publisher menu across choices", async () => {
  const { readHistoryPage } = await import("../../netlify/functions/lib/history-view.mjs");
  const asOf = "2026-12-03T23:59:59.000Z";
  const rows = [
    { key: "b", headline: "Second", source_id: "b", source: "Beta", published_at: "2026-11-26T23:59:59.200Z", collected_at: "2026-11-26T23:59:59.200Z" },
    { key: "a", headline: "First", source_id: "a", source: "Alpha", published_at: asOf, collected_at: asOf },
    { key: "c", headline: "Later", source_id: "c", source: "Gamma", published_at: asOf, collected_at: "2026-12-04T00:00:00Z" },
  ];
  const read = async day => rows.filter(row => row.collected_at.slice(0,10) === day);
  const page = (params, when) => readHistoryPage(new URLSearchParams(params), read, new Date(when));
  const original = await page({}, asOf);
  const after = await page({as_of: original.as_of}, "2026-12-04T00:00:04.000Z");
  assert.deepEqual(after.items, original.items);
  assert.equal(after.total, 2);
  const selected = await page({as_of: original.as_of, source: "b"}, "2026-12-04T00:00:04.000Z");
  assert.deepEqual(selected.items.map(x => x.key), ["b"]);
  assert.deepEqual(selected.publishers.map(x => x.id), ["a", "b"]);
  await assert.rejects(page({as_of: original.as_of}, "2026-12-07T00:00:00.000Z"), /expired/);
});

test("shared links use exact retained IDs and never return an unrelated headline", async () => {
  const { readHistoryPage } = await import("../../netlify/functions/lib/history-view.mjs");
  const now = new Date("2026-12-22T10:00:00Z");
  const row = (id, date) => ({id, source_id: "a", source: "Alpha", published_at: date, collected_at: date});
  const rows = [row("old", "2026-12-15T09:59:00Z"), row("422", "2026-12-19T03:00:00Z"),
    row("4220", "2026-12-21T07:00:00Z")];
  const lookup = story => readHistoryPage(new URLSearchParams({story, limit:"1"}),
    day => rows.filter(r => r.collected_at.startsWith(day)), now);
  assert.deepEqual((await lookup("422")).items.map(r => r.id), ["422"]);
  assert.equal((await lookup("old")).total, 0);
  assert.equal((await lookup("missing")).total, 0);
});

test('daily key indexes are reused, invalidated by version and removed with the day', async () => {
  const { d1History } = await import('../../cloudflare/d1-history.mjs');
  const {sqlite,db} = fixture();
  const history = d1History(db,false);
  const day = 'history:2026-12-20';
  const insert = sqlite.prepare('INSERT INTO news69_state(key,value) VALUES (?,?)');
  const keys = Array.from({length:900},(_,i)=>({key:'k'+i,summary:'fixture'.repeat(60)}));
  insert.run(day,JSON.stringify(keys));
  const find = () => history.findHistoryArticleKeys([day],['k400','k0','new']);
  assert.deepEqual((await find()).sort(), ['k0','k400']);
  const index = sqlite.prepare("SELECT version,value FROM news69_state WHERE key='history-keys:2026-12-20'");
  assert.equal(JSON.parse(index.get().value).length,900);
  const before = sqlite.prepare('SELECT total_changes() n').get().n;
  assert.deepEqual((await find()).sort(),['k0','k400']);
  assert.equal(sqlite.prepare('SELECT total_changes() n').get().n,before);
  sqlite.prepare("UPDATE news69_state SET version=version+1,value=? WHERE key=?").run('[{"key":"new"}]',day);
  assert.deepEqual(await find(),['new']);
  assert.equal(index.get().version,2);
  await history.deleteHistoryDay(day);
  assert.equal(index.get(),undefined);
  assert.deepEqual(await find(),[]);
  sqlite.close();
});
