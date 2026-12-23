import { d1History } from "./d1-history.mjs";
import { publishingRecords } from "./d1-publishing.mjs";
import { env } from "cloudflare:workers";

function database() {
  if (!env.NEWS69_STATE) throw new Error("D1 binding NEWS69_STATE is not configured");
  return env.NEWS69_STATE;
}

export function getStore({ name }) {
  if (name !== "news69-primary") throw new Error("Unknown store");

  const publishing = publishingRecords(database(), env.NEWS69_PUBLISHING_PARTS === "true");
  return {
    deliveryStore: publishing.deliveryStore,
    mayHavePublishingWork: publishing.mayHaveWork,
    ...d1History(database(), env.NEWS69_ARCHIVE_SHARDS === "true"),
    async get(key) {
      if (key === "publishing:state") return (await publishing.read())?.data ?? null;
      const row = await database()
        .prepare("SELECT value FROM news69_state WHERE key = ?")
        .bind(key)
        .first();
      return row ? JSON.parse(row.value) : null;
    },

    async getWithMetadata(key) {
      if (key === "publishing:state") return publishing.read();
      const row = await database()
        .prepare("SELECT value, version FROM news69_state WHERE key = ?")
        .bind(key)
        .first();
      return row
        ? { data: JSON.parse(row.value), etag: String(row.version), metadata: {} }
        : null;
    },

    async setJSON(key, data, options = {}) {
      if (key === "publishing:state") return publishing.set(data, options);
      const value = JSON.stringify(data);
      let result;

      if (options.onlyIfNew) {
        result = await database()
          .prepare("INSERT OR IGNORE INTO news69_state (key, value, version) VALUES (?, ?, 1)")
          .bind(key, value)
          .run();
      } else if (options.onlyIfMatch) {
        result = await database()
          .prepare("UPDATE news69_state SET value = ?, version = version + 1 WHERE key = ? AND version = ?")
          .bind(value, key, Number(options.onlyIfMatch))
          .run();
      } else {
        result = await database()
          .prepare("INSERT INTO news69_state (key, value, version) VALUES (?, ?, 1) ON CONFLICT(key) DO UPDATE SET value = excluded.value, version = news69_state.version + 1")
          .bind(key, value)
          .run();
      }

      return { modified: result.meta.changes === 1 };
    },

    async delete(key) {
      if (key === "publishing:state") return publishing.remove();
      await database().prepare("DELETE FROM news69_state WHERE key = ?").bind(key).run();
    }
  };
}
