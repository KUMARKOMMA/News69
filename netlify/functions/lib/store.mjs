import { atomicUpdater } from "./atomic.mjs";
import { getStore } from "@netlify/blobs";

// Open the shared store at operation time so each invocation uses the
// current Netlify Functions storage context instead of a captured token.
function primaryStore() {
  return getStore({ name: "news69-primary", consistency: "strong" });
}

export async function readJSON(key, fallback = null) {
  if (key.startsWith("history:")) {
    const store = primaryStore();
    // An incomplete archive must not be returned as a successful empty result.
    if (store.readHistoryDay) return store.readHistoryDay(key);
    return (await store.get(key, { type: "json" })) ?? fallback;
  }
  try {
    return (await primaryStore().get(key, { type: "json" })) ?? fallback;
  } catch {
    return fallback;
  }
}

export async function mayHavePublishingWork(target) {
  const store = primaryStore();
  return store.mayHavePublishingWork ? store.mayHavePublishingWork(target) : true;
}

export async function findHistoryArticleKeys(days, articleKeys) {
  const store = primaryStore();
  if (typeof store.findHistoryArticleKeys === "function") {
    return new Set(await store.findHistoryArticleKeys(days, articleKeys));
  }
  const existing = await Promise.all(days.map(day => readJSON(day, [])));
  return new Set(existing.flat().map(item => item.key));
}

// D1 opts into bounded chunks after all readers support the mixed layout.
export async function writeHistoryDay(key, rows, replace = false) {
  const store = primaryStore();
  if (store.writeHistoryShards && await store.writeHistoryShards(key, rows, replace)) return;
  await atomicUpdater(store)(key, [], previous => {
    const merged = new Map(previous.map(row => [row.key || row.id, row]));
    for (const row of rows) {
      const id = row.key || row.id;
      if (!merged.has(id) || replace) merged.set(id, row);
    }
    previous.splice(0, previous.length, ...merged.values());
    if (store.legacyHistoryByteLimit && Buffer.byteLength(JSON.stringify(previous)) > store.legacyHistoryByteLimit) {
      throw new Error("Legacy archive row nearly full; enable the staged archive writer");
    }
  });
}

export async function writeJSON(key, value) {
  await primaryStore().setJSON(key, value);
}

export async function removeKey(key) {
  const store = primaryStore();
  if (key.startsWith("history:") && store.deleteHistoryDay) return store.deleteHistoryDay(key);
  await store.delete(key);
}

export function jsonResponse(body, status = 200, headers = {}) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store", ...headers },
  });
}

export async function versionedJSON(key) {
  return await primaryStore().getWithMetadata(key, { type: "json" });
}

export async function conditionalJSON(key, value, etag) {
  const result = await primaryStore().setJSON(
    key,
    value,
    etag ? { onlyIfMatch: etag } : { onlyIfNew: true },
  );
  if (!result.modified) {
    throw Object.assign(new Error("Saved data changed. Reload before retrying."), {
      status: 409,
    });
  }
}
