import { env } from "cloudflare:workers";

// One strongly consistent object per existing News69 record. Conditional puts
// preserve the optimistic locking contract used for sessions and publishing.
export function getStore({ name }) {
  if (name !== "news69-primary") throw new Error("Unknown store");
  const bucket = env.NEWS69_STATE;
  return {
    async get(key) {
      const object = await bucket.get(key);
      return object ? object.json() : null;
    },
    async getWithMetadata(key) {
      const object = await bucket.get(key);
      return object ? { data: await object.json(), etag: object.etag, metadata: {} } : null;
    },
    async setJSON(key, data, options = {}) {
      const onlyIf = options.onlyIfNew ? { etagDoesNotMatch: "*" }
        : options.onlyIfMatch ? { etagMatches: options.onlyIfMatch } : undefined;
      const result = await bucket.put(key, JSON.stringify(data), { onlyIf });
      return { modified: result !== null };
    },
    delete(key) { return bucket.delete(key); }
  };
}
