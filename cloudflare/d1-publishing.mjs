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
  // A full, empty minute should need one small read and no lease writes.
  // The flags are part of the same CAS as the job chunks. Older manifests
  // and legacy records always take the normal delivery path.
  async function mayHaveWork(target) {
    const head = await db.prepare(`
      SELECT json_extract(value,'$.format') AS format,
             json_extract(value,'$.idle') AS idle
      FROM news69_state WHERE key=?
    `).bind(KEY).first();
    if (head?.format !== FORMAT || !head.idle) return true;
    const idle = JSON.parse(head.idle);
    return (target ? [target] : sections).some(name => idle[name] !== true);
  }

  async function read(target) {
    // One SQLite statement gives the manifest and all referenced parts from
    // one consistent snapshot, including during simultaneous Worker requests.
    // A sender needs the shared configuration and one job array. In
    // particular it must not parse/clone/re-encode every retained seen ID.
    const jobs = PREFIX + target + '-jobs';
    const {results} = target
      ? await db.prepare(
        'SELECT key,value,version FROM news69_state WHERE key=? OR (key>=? AND key<?) OR (key>=? AND key<?)'
      ).bind(KEY, PREFIX+'base:', PREFIX+'base;', jobs+':', jobs+';').all()
      : await db.prepare(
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
      if (target && (section !== target || key !== 'jobs')) continue;
      const name = section + '-' + key;
      if (Object.hasOwn(manifest.counts, name)) data[section][key] = field(name);
    }
    // All parts were freshly JSON-decoded in this read. The caller owns
    // the snapshot, including on a CAS retry. No object is shared or cached.
    return {data, etag:String(head.version), metadata:{}, detachedSnapshot:true};
  }

  async function writeOnce(data, options, target) {
    const head = await db.prepare(`
      SELECT version, json_extract(value,'$.format') AS format,
             json_extract(value,'$.counts') AS counts, json_extract(value,'$.idle') AS idle
      FROM news69_state WHERE key=?
    `).bind(KEY).first();
    if ((options.onlyIfNew && head) || (options.onlyIfMatch && String(head?.version) !== options.onlyIfMatch)) return {modified:false};
    if (!allowConversion && head?.format !== FORMAT) {
      const encoded = JSON.stringify(data);
      const result = head
        ? await db.prepare('UPDATE news69_state SET value=?,version=version+1 WHERE key=? AND version=?').bind(encoded,KEY,head.version).run()
        : await db.prepare('INSERT OR IGNORE INTO news69_state(key,value) VALUES (?,?)').bind(KEY,encoded).run();
      return {modified:result.meta.changes === 1};
    }
    const {parts,counts} = splitState(data);
    const previous = head?.format === FORMAT ? JSON.parse(head.counts) : {};
    if (target && head?.format === FORMAT) {
      // Partial state is only valid against the exact manifest that supplied
      // it. Keep all unread fields and their chunks in that same transaction.
      if (!options.onlyIfMatch || !counts[target+'-jobs']) throw Error('Invalid delivery update');
      for (const [name,count] of Object.entries(previous)) {
        if (name !== 'base' && name !== target+'-jobs') counts[name] = count;
      }
    }
    const idle = target && head?.format === FORMAT && head.idle ? JSON.parse(head.idle) : {};
    for (const name of sections) {
      const jobs = data[name]?.jobs;
      if (Array.isArray(jobs)) idle[name] = !jobs.some(job => job.status === 'pending' || job.status === 'sending');
    }
    const manifest = JSON.stringify({format:FORMAT,counts,idle,write:crypto.randomUUID()});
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
  function deliveryStore(target) {
    if (!sections.includes(target)) throw new Error('Unknown publishing destination');
    return {
      getWithMetadata: () => read(target),
      setJSON: (_key, data, options) => writeOnce(data, options, target),
    };
  }
  return {read,set,remove,deliveryStore,mayHaveWork};
}
