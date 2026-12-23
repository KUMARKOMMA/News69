// Shards share the existing indexed keyspace. Backfill keys sort before live writes.
const prefixFor = dayKey => "history-part:" + dayKey.slice("history:".length) + ":";
const upperBound = prefix => prefix.slice(0, -1) + ";";
const indexFor = dayKey => "history-keys:" + dayKey.slice("history:".length);
const rowIdentity = row => row.key || row.id;
const byteLength = value => Buffer.byteLength(value);
const CHUNK_BYTES = 256_000;
const MAX_RECORD_BYTES = 1_900_000;

export function d1History(db, shardWrites) {
  async function readHistoryDay(dayKey) {
    const original = await db.prepare("SELECT value FROM news69_state WHERE key = ?").bind(dayKey).first();
    const merged = new Map();
    function merge(rows) {
      for (const row of rows) merged.set(rowIdentity(row) || Symbol(), row);
    }
    if (original) merge(JSON.parse(original.value));
    const prefix = prefixFor(dayKey);
    let after = prefix;
    for (;;) {
      const { results } = await db.prepare(
        "SELECT key, value FROM news69_state WHERE key > ? AND key < ? ORDER BY key LIMIT 4"
      ).bind(after, upperBound(prefix)).all();
      for (const chunk of results) {
        merge(JSON.parse(chunk.value));
        after = chunk.key;
      }
      if (results.length < 4) return [...merged.values()];
    }
  }

  async function appendChunks(dayKey, rows) {
    const prefix = prefixFor(dayKey) + "w:";
    const end = upperBound(prefix);
    // Validate the input before the first write. Chunks that already committed
    // stay readable if an invocation is interrupted; the collector can retry.
    const encoded = rows.map(row => {
      if (!rowIdentity(row)) throw new Error("Archive story has no identity");
      const json = JSON.stringify(row);
      const bytes = byteLength(json);
      if (bytes + byteLength(prefix) + 32 > MAX_RECORD_BYTES) throw new Error("One archive story exceeds the database row limit");
      return { json, bytes };
    });
    let index = 0, conflicts = 0;
    while (index < encoded.length) {
      const last = await db.prepare(
        "SELECT key,value,version FROM news69_state WHERE key > ? AND key < ? ORDER BY key DESC LIMIT 1"
      ).bind(prefix, end).first();
      let original = last?.value || "[]";
      const extend = last && byteLength(original) + encoded[index].bytes + 1 <= CHUNK_BYTES;
      if (!extend) original = "[]";
      const parts = [];
      let bytes = byteLength(original), next = index;
      while (next < encoded.length) {
        const row = encoded[next];
        if (parts.length && bytes + row.bytes + 1 > CHUNK_BYTES) break;
        parts.push(row.json);
        bytes += row.bytes + 1;
        next++;
      }
      const value = original.slice(0, -1) + (original.length > 2 ? "," : "") + parts.join(",") + "]";
      let written;
      if (extend) {
        written = await db.prepare(`
          UPDATE news69_state SET value=?, version=version+1 WHERE key=? AND version=?
          AND NOT EXISTS (SELECT 1 FROM news69_state WHERE key > ? AND key < ?)
        `).bind(value, last.key, last.version, last.key, end).run();
      } else {
        const number = last ? Number(last.key.slice(prefix.length)) + 1 : 1;
        const key = prefix + String(number).padStart(8, "0");
        written = await db.prepare("INSERT OR IGNORE INTO news69_state (key,value) VALUES (?,?)").bind(key,value).run();
      }
      if (written.meta.changes) {
        index = next;
        conflicts = 0;
      } else if (++conflicts >= 12) {
        throw new Error("Concurrent archive updates; retry collection");
      }
    }
  }

  return {
    readHistoryDay,
    legacyHistoryByteLimit: MAX_RECORD_BYTES,
    async writeHistoryShards(dayKey, rows, replace) {
      if (!shardWrites) return false;
      if (replace) {
        // The private legacy importer can restart after a partially committed batch.
        const previous = new Map((await readHistoryDay(dayKey)).map(row => [rowIdentity(row), JSON.stringify(row)]));
        rows = rows.filter(row => previous.get(rowIdentity(row)) !== JSON.stringify(row));
      }
      await appendChunks(dayKey, rows);
      return true;
    },
    async deleteHistoryDay(dayKey) {
      const prefix = prefixFor(dayKey);
      await db.batch([
        db.prepare("DELETE FROM news69_state WHERE key IN (?,?)").bind(dayKey, indexFor(dayKey)),
        db.prepare("DELETE FROM news69_state WHERE key > ? AND key < ?").bind(prefix, upperBound(prefix)),
      ]);
    },
    async findHistoryArticleKeys(days, articleKeys) {
      if (!articleKeys.length) return [];
      const bounds = days.map(day => [prefixFor(day), upperBound(prefixFor(day))]);
      // A compact, rebuildable key list is valid only for its exact day
      // version. Keep the index in the existing primary key space. The CASE
      // avoids walking unchanged JSON archives on every five-minute refresh.
      // Mixed-format shard rows are always read, including late backfills.
      const {results} = await db.prepare(`
        SELECT h.key, h.version, i.version IS NULL AS rebuild,
          CASE WHEN i.version IS NOT NULL THEN i.value ELSE
            (SELECT json_group_array(json_extract(entry.value,'$.key'))
             FROM json_each(h.value) AS entry) END AS ids
        FROM news69_state h
        LEFT JOIN news69_state i ON i.key='history-keys:' || substr(h.key,9)
          AND i.version=h.version AND json_valid(i.value)
        WHERE h.key IN (SELECT value FROM json_each(?))
        UNION ALL
        SELECT history.key, history.version, 0,
          (SELECT json_group_array(json_extract(entry.value,'$.key'))
           FROM json_each(history.value) AS entry)
        FROM json_each(?) AS dates CROSS JOIN news69_state AS history
        WHERE history.key > json_extract(dates.value,'$[0]') AND history.key < json_extract(dates.value,'$[1]')
      `).bind(JSON.stringify(days), JSON.stringify(bounds)).all();
      const wanted = new Set(articleKeys), found = new Set(), updates = [];
      for (const row of results) {
        for (const key of JSON.parse(row.ids)) if (wanted.has(key)) found.add(key);
        if (row.rebuild && byteLength(row.ids) < MAX_RECORD_BYTES) {
          updates.push(db.prepare(`
            INSERT INTO news69_state(key,value,version)
            SELECT ?,?,version FROM news69_state WHERE key=? AND version=?
            ON CONFLICT(key) DO UPDATE SET value=excluded.value,version=excluded.version
          `).bind(indexFor(row.key), row.ids, row.key, row.version));
        }
      }
      if (updates.length) {
        // A cache failure must not drop new articles. Lookup errors above
        // still propagate so they cannot cause a duplicate archive write.
        try { await db.batch(updates); }
        catch { console.warn("Archive index refresh deferred"); }
      }
      return [...found];
    },
  };
}
