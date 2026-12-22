const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");
const cheerio = require("cheerio/slim");
const { test } = require("node:test");

function fixture() {
  const records = new Map();
  const requests = [];
  let fetchPage;
  let rejectNextWrite = false;
  const backend = {
    async getWithMetadata(key) {
      return structuredClone(records.get(key) || null);
    },
    async setJSON(key, data, options) {
      const old = records.get(key);
      if (rejectNextWrite || (options.onlyIfNew && old) || (options.onlyIfMatch && old?.etag !== options.onlyIfMatch)) {
        rejectNextWrite = false;
        return { modified: false };
      }
      records.set(key, { data: structuredClone(data), etag: String(Number(old?.etag || 0) + 1) });
      return { modified: true };
    },
  };
  const env = {
    NEWS69_PUBLISH_ENABLED: "true", NEWS69_TELEGRAM_BOT_TOKEN: "mock-only",
    NEWS69_RUNTIME_CONTEXT: "production", NEWS69_DELIVERY_CUTOVER_READY: "true",
  };
  const context = vm.createContext({
    console, Date, Buffer, URL, AbortSignal, process: { env }, structuredClone,
    fetch: async input => {
      const url = new URL(input);
      assert.equal(url.origin, "https://t.me");
      assert.equal(url.pathname, "/s/knews69");
      const before = url.searchParams.get("before");
      requests.push(before);
      return fetchPage(before);
    },
  });
  const folder = path.resolve("netlify/functions/lib");
  const loaded = new Map();
  async function moduleAt(file) {
    if (loaded.has(file)) return loaded.get(file);
    const names = new Map([["@netlify/blobs", { getStore: () => backend }], ["node:crypto", crypto], ["node:timers/promises", {setTimeout:async()=>{}}], ["cheerio", cheerio]]);
    const value = names.get(file);
    const mod = value
      ? new vm.SyntheticModule(Object.keys(value), function () {
        for (const [key, entry] of Object.entries(value)) this.setExport(key, entry);
      }, { context, identifier: file })
      : new vm.SourceTextModule(fs.readFileSync(file, "utf8"), { context, identifier: file });
    loaded.set(file, mod);
    await mod.link((name, parent) => moduleAt(name.startsWith(".") ? path.resolve(path.dirname(parent.identifier), name) : name));
    return mod;
  }
  return {
    records, requests,
    respondWith(handler) { fetchPage = handler; },
    conflictOnce() { rejectNextWrite = true; },
    async api(name) {
      const mod = await moduleAt(path.join(folder, name + ".mjs"));
      await mod.evaluate();
      return mod.namespace;
    },
  };
}

function page(ids, overrides = {}) {
  const time = new Date(Date.now() - 10000).toISOString();
  const messages = ids.map(id => `<div class="tgme_widget_message" data-post="knews69/${id}">
    <span class="tgme_widget_message_date"><time datetime="${time}"></time></span>
    <div class="tgme_widget_message_text">${overrides[id] || "Post " + id}</div></div>`).join("");
  return new Response(`<div class="tgme_channel_history">${messages}</div>`, { headers: { "content-type": "text/html" } });
}

test("publishing preserves first-run baseline, queues 75 groups and retains active jobs above 300", async () => {
  const f = fixture(), api = await f.api("publishing");
  const config = { revision: 1, enabled: true, format: "individual", publishers: [], region: "All", channel: "fixture" };
  const key = "publishing:state";
  const now = Date.now();
  f.records.set(key, { etag: "1", data: { primary: {
    config, baseline: true, seen: {}, audit: [], jobs: [{ id: "in-flight", status: "sending", created_at: now - 9 * 86400000 }],
  } } });
  const item = id => ({ url: "https://example.invalid/" + id, headline: "Story " + id, source: "Fixture" });
  const jobs = () => f.records.get(key).data.primary.jobs;
  await api.enqueuePublishing([item(0)]);
  assert.equal(jobs().length, 1);
  const first = Array.from({ length: 75 }, (_, i) => item(i + 1));
  await api.enqueuePublishing(first);
  await api.enqueuePublishing(first);
  assert.equal(jobs().filter(job => job.status === "pending").length, 75);
  await api.enqueuePublishing(Array.from({ length: 260 }, (_, i) => item(i + 76)));
  assert.equal(jobs().length, 336);
  assert.equal(jobs()[0].id, "in-flight");
  assert.equal(new Set(jobs().slice(1).map(job => job.buttons[0].url)).size, 335);
});

test("a failed second page resumes before advancing a legacy cursor, including after a write conflict", async () => {
  const f = fixture(), api = await f.api("telegram");
  f.records.set("telegram:public-import-cursor:knews69", { etag: "1", data: { message_id: "4" } });
  let failing = true;
  f.respondWith(before => {
    if (!before) return page([7, 8, 9]);
    assert.equal(before, "7");
    if (failing) throw Error("fixture provider offline");
    return page([4, 5, 6]);
  });
  const first = await api.syncPublicTelegramImports();
  assert.equal(first.imported, 3);
  assert.equal(first.catching_up, true);
  const current = () => f.records.get("telegram:state").data;
  assert.deepEqual(current().public_imports.knews69, { message_id: "4", before: "7", newest: "9" });
  failing = false;
  f.conflictOnce();
  assert.equal((await api.syncPublicTelegramImports()).imported, 2);
  assert.deepEqual(f.requests, [null, "7", "7", "7"]);
  assert.deepEqual(current().public_imports.knews69, { message_id: "9" });
  assert.deepEqual(current().feed.items.map(item => item.message_id).sort(), ["5", "6", "7", "8", "9"]);
  assert.equal((await api.syncPublicTelegramImports()).imported, 0);
});

test("four-page limit persists progress and a deleted newest message cannot rewind it", async () => {
  const f = fixture(), api = await f.api("telegram");
  let latest = 7;
  f.respondWith(before => page([before ? Number(before) - 1 : latest]));
  assert.equal((await api.syncPublicTelegramImports()).catching_up, true);
  assert.equal((await api.syncPublicTelegramImports()).catching_up, false);
  assert.deepEqual(f.requests, [null, "7", "6", "5", "4", "3", "2"]);
  assert.equal(f.records.get("telegram:state").data.feed.items.length, 7);
  latest = 6;
  assert.equal((await api.syncPublicTelegramImports()).imported, 0);
  assert.deepEqual(f.records.get("telegram:state").data.public_imports.knews69, { message_id: "7" });
});
