// D1 keeps the job list and its deduplication records in a single transaction.
// Each destination's seen IDs and jobs use separate rows to avoid rewriting
// unrelated state when a delivery changes a job.
const KEY = 'publishing:state';
const PREFIX = 'publishing:part:';
const END = 'publishing:part;';
const FORMAT = 'news69-publishing-parts-v1';
const CHARS_PER_PART = 180_000;
const sections = ['primary', 'secondary'];
const fields = ['seen', 'jobs'];

function splitState(data) {
  const rest = {...data}, values = {};
  for (const section of sections) {
    if (!data[section]) continue;
    rest[section] = {...data[section]};
    for (const field of fields) {
      if (!Object.hasOwn(rest[section], field)) continue;
      values[section + '-' + field] = rest[section][field];
      delete rest[section][field];
    }
  }
  values.base = rest;
  const parts = new Map(), counts = {};
  for (const [name, value] of Object.entries(values)) {
    const json = JSON.stringify(value);
    let n = 0;
    for (let start = 0; start < json.length;) {
      let end = Math.min(json.length, start + CHARS_PER_PART);
      // Keep surrogate pairs intact when D1 encodes each binding as UTF-8.
      const last = json.charCodeAt(end - 1);
      if (last >= 0xd800 && last <= 0xdbff && end < json.length) end--;
      parts.set(PREFIX + name + ':' + n++, json.slice(start, end));
      start = end;
    }
    counts[name] = n;
  }
  return {parts, counts};
}

export function publishingRecords(db, allowConversion) {
  async function read() {
    // One SQLite statement gives the manifest and all referenced parts from
    // one consistent snapshot, including during simultaneous Worker requests.
    const {results} = await db.prepare(
      'SELECT key,value,version FROM news69_state WHERE key=? OR (key>=? AND key<?)'
    ).bind(KEY, PREFIX, END).all();
    const head = results.find(row => row.key === KEY);
    if (!head) return null;
    const manifest = JSON.parse(head.value);
    if (manifest?.format !== FORMAT) return {data:manifest, etag:String(head.version), metadata:{}};
    const rows = new Map(results.map(row => [row.key,row.value]));
    function field(name) {
      const count = manifest.counts[name], chunks = [];
      if (!Number.isSafeInteger(count) || count < 1) throw new Error('Invalid Telegram storage manifest');
      for (let i = 0; i < count; i++) {
        const key = PREFIX + name + ':' + i;
        if (!rows.has(key)) throw new Error('Incomplete Telegram storage record');
        chunks.push(rows.get(key));
      }
      return JSON.parse(chunks.join(''));
    }
    const data = field('base');
    for (const section of sections) for (const key of fields) {
      const name = section + '-' + key;
      if (Object.hasOwn(manifest.counts, name)) data[section][key] = field(name);
    }
    return {data, etag:String(head.version), metadata:{}};
  }

  async function writeOnce(data, options) {
    const head = await db.prepare('SELECT version, json_extract(value,\'$.format\') AS format, json_extract(value,\'$.counts\') AS counts FROM news69_state WHERE key=?').bind(KEY).first();
    if ((options.onlyIfNew && head) || (options.onlyIfMatch && String(head?.version) !== options.onlyIfMatch)) return {modified:false};
    if (!allowConversion && head?.format !== FORMAT) {
      const encoded = JSON.stringify(data);
      const result = head
        ? await db.prepare('UPDATE news69_state SET value=?,version=version+1 WHERE key=? AND version=?').bind(encoded,KEY,head.version).run()
        : await db.prepare('INSERT OR IGNORE INTO news69_state(key,value) VALUES (?,?)').bind(KEY,encoded).run();
      return {modified:result.meta.changes === 1};
    }
    const {parts,counts} = splitState(data);
    const manifest = JSON.stringify({format:FORMAT,counts,write:crypto.randomUUID()});
    const batch = [head
      ? db.prepare('UPDATE news69_state SET value=?, version=version+1 WHERE key=? AND version=?').bind(manifest,KEY,head.version)
      : db.prepare('INSERT OR IGNORE INTO news69_state(key,value) VALUES (?,?)').bind(KEY,manifest)];
    // The nonce guards every statement when the preceding compare-and-swap
    // lost a race. D1 rolls the whole batch back if any individual write fails.
    const owns = 'EXISTS (SELECT 1 FROM news69_state WHERE key=? AND value=?)';
    for (const [key,value] of parts) batch.push(db.prepare(
      'INSERT INTO news69_state(key,value) SELECT ?,? WHERE '+owns+
      ' ON CONFLICT(key) DO UPDATE SET value=excluded.value, version=version+1 WHERE value<>excluded.value'
    ).bind(key,value,KEY,manifest));
    const previous = head?.format === FORMAT ? JSON.parse(head.counts) : {};
    for (const [name,count] of Object.entries(previous)) {
      for (let i = counts[name] || 0; i < count; i++) {
        batch.push(db.prepare('DELETE FROM news69_state WHERE key=? AND '+owns).bind(PREFIX+name+':'+i,KEY,manifest));
      }
    }
    const result = await db.batch(batch);
    return {modified:result[0].meta.changes === 1};
  }
  async function set(data, options = {}) {
    for (let attempt = 0; attempt < 12; attempt++) {
      const result = await writeOnce(data, options);
      if (result.modified || options.onlyIfMatch || options.onlyIfNew) return result;
    }
    throw new Error('Concurrent Telegram queue writes; retry the update');
  }
  async function remove() {
    await db.batch([db.prepare('DELETE FROM news69_state WHERE key=?').bind(KEY),
      db.prepare('DELETE FROM news69_state WHERE key>=? AND key<?').bind(PREFIX,END)]);
  }
  return {read,set,remove};
}
