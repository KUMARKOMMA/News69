// Print one bounded statement for operator review. This tool opens no connection.
// node scripts/archive_shards.mjs copy 2026-12-01 0   (then 50, 100, ...)
// node scripts/archive_shards.mjs verify 2026-12-01
// Enable the staged writer before copying so the original day is stable.
import { pathToFileURL } from "node:url";

export const batchSize = 50;

export function archiveStatement(mode, day, offset = 0) {
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || new Date(day).toISOString().slice(0,10) !== day) {
    throw new Error("Supply a valid UTC calendar day");
  }
  if (!Number.isSafeInteger(offset) || offset < 0 || offset % batchSize) throw new Error("Offset must be a non-negative multiple of 50");
  const legacy = "'history:" + day + "'";
  const prefix = "history-part:" + day + ":b:";
  if (mode === "copy") {
    const key = "'" + prefix + String(offset).padStart(8, "0") + "'";
    return `INSERT OR IGNORE INTO news69_state(key,value)
SELECT ${key},json_group_array(json(article)) FROM
(SELECT item.value AS article FROM news69_state AS h,json_each(h.value) AS item
 WHERE h.key=${legacy} ORDER BY CAST(item.key AS INTEGER) LIMIT ${batchSize} OFFSET ${offset})
HAVING count(*)>0;`;
  }
  if (mode === "verify") {
    return `WITH original AS (
 SELECT CAST(item.key AS INTEGER) AS idx,item.value FROM news69_state AS h,json_each(h.value) AS item WHERE h.key=${legacy}
), copied AS (
 SELECT CAST(substr(h.key,${prefix.length + 1}) AS INTEGER)+CAST(item.key AS INTEGER) AS idx,item.value
 FROM news69_state AS h,json_each(h.value) AS item WHERE h.key>'${prefix}' AND h.key<'${prefix.slice(0,-1)};'
) SELECT EXISTS(SELECT 1 FROM news69_state WHERE key=${legacy}) AS original_present,
 (SELECT count(*) FROM original) AS original_count, (SELECT count(*) FROM copied) AS copied_count,
 (SELECT count(*) FROM (SELECT idx,value FROM original EXCEPT SELECT idx,value FROM copied)) AS missing_or_different,
 (SELECT count(*) FROM (SELECT idx,value FROM copied EXCEPT SELECT idx,value FROM original)) AS extra_or_different;`;
  }
  throw new Error("Choose copy or verify");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(archiveStatement(process.argv[2], process.argv[3], Number(process.argv[4] || 0)));
}
