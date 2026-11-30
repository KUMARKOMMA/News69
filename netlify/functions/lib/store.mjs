import { getStore } from "@netlify/blobs";

// Open the shared store at operation time so each invocation uses the
// current Netlify Functions storage context instead of a captured token.
function primaryStore() {
  return getStore({ name: "news69-primary", consistency: "strong" });
}

export async function readJSON(key, fallback = null) {
  try {
    return (await primaryStore().get(key, { type: "json" })) ?? fallback;
  } catch {
    return fallback;
  }
}

export async function findHistoryArticleKeys(days, articleKeys) {
  const store = primaryStore();
  if (typeof store.findHistoryArticleKeys === "function") {
    return new Set(await store.findHistoryArticleKeys(days, articleKeys));
  }
  const existing = await Promise.all(days.map(day => readJSON(day, [])));
  return new Set(existing.flat().map(item => item.key));
}

export async function writeJSON(key, value) {
  await primaryStore().setJSON(key, value);
}

export async function removeKey(key) {
  await primaryStore().delete(key);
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
