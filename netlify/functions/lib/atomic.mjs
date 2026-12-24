import { randomUUID } from "node:crypto";
import { getStore } from "@netlify/blobs";

const primaryStore = () =>
  getStore({ name: "news69-primary", consistency: "strong" });

// Mutators may decline a write based on the same strongly consistent read.
export const SKIP_WRITE = Symbol("skip storage write");

export function atomicUpdater(backend) {
  const getBackend = () => (typeof backend === "function" ? backend() : backend);
  return async (key, fallback, change, deliveryTarget) => {
    for (let attempt = 0; attempt < 12; attempt++) {
      // Resolve the backend for each compare-and-swap attempt. Netlify's
      // function storage context can rotate while a warm function is reused.
      const backend = getBackend();
      const store = key === "publishing:state" && deliveryTarget && backend.deliveryStore
        ? backend.deliveryStore(deliveryTarget) : backend;
      const old = await store.getWithMetadata(key, { type: "json" });
      const value = key === "publishing:state" && old?.detachedSnapshot === true
        ? old.data : structuredClone(old?.data ?? fallback);
      const result = change(value);
      if (result === SKIP_WRITE) return null;
      if (Buffer.byteLength(JSON.stringify(value)) > 4_800_000) {
        throw new Error("Storage record exceeds safe size");
      }
      const write = await store.setJSON(
        key,
        value,
        old ? { onlyIfMatch: old.etag } : { onlyIfNew: true },
      );
      if (write.modified) return result;
    }
    throw Object.assign(new Error("Settings changed concurrently. Please retry."), {
      status: 409,
    });
  };
}

export const mutateJSON = atomicUpdater(primaryStore);

export async function lease(key, seconds = 90) {
  const token = randomUUID();
  const ok = await mutateJSON(key, {}, (value) => {
    if (value.until > Date.now()) return SKIP_WRITE;
    value.token = token;
    value.until = Date.now() + seconds * 1000;
    return true;
  });
  return ok
    ? async () =>
        mutateJSON(key, {}, (value) => {
          if (value.token === token) value.until = 0;
        })
    : null;
}
