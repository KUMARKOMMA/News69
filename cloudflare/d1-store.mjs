import { env } from "cloudflare:workers";

function database() {
  if (!env.NEWS69_STATE) throw new Error("D1 binding NEWS69_STATE is not configured");
  return env.NEWS69_STATE;
}

export function getStore({ name }) {
  if (name !== "news69-primary") throw new Error("Unknown store");

  return {
    async get(key) {
      const row = await database()
        .prepare("SELECT value FROM news69_state WHERE key = ?")
        .bind(key)
        .first();
      return row ? JSON.parse(row.value) : null;
    },

    async findHistoryArticleKeys(days, articleKeys) {
      const { results } = await database().prepare(`
        SELECT DISTINCT json_extract(entry.value, '$.key') AS article_key
        FROM news69_state AS history, json_each(history.value) AS entry
        WHERE history.key IN (SELECT value FROM json_each(?))
          AND json_extract(entry.value, '$.key') IN (SELECT value FROM json_each(?))
      `).bind(JSON.stringify(days), JSON.stringify(articleKeys)).all();
      return results.map(row => row.article_key);
    },

    async getWithMetadata(key) {
      const row = await database()
        .prepare("SELECT value, version FROM news69_state WHERE key = ?")
        .bind(key)
        .first();
      return row
        ? { data: JSON.parse(row.value), etag: String(row.version), metadata: {} }
        : null;
    },

    async setJSON(key, data, options = {}) {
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
      await database().prepare("DELETE FROM news69_state WHERE key = ?").bind(key).run();
    }
  };
}
