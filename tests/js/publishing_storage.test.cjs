const assert = require('node:assert/strict');
const {test} = require('node:test');
const {DatabaseSync} = require('node:sqlite');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');

test('oversized Telegram state converts atomically and preserves pending jobs, IDs and revisions', async () => {
  const {publishingRecords} = await import('../../cloudflare/d1-publishing.mjs');
  const sql = new DatabaseSync(':memory:');
  sql.exec(readFileSync(join(__dirname, '../../cloudflare/schema.sql'), 'utf8'));
  let failNext = false;
  const db = {
    prepare(text) {return {bind(...args) {
      const stmt = sql.prepare(text);
      return {
        first:async () => stmt.get(...args),
        all:async () => ({results: stmt.all(...args)}),
        run:() => ({meta:{changes:stmt.run(...args).changes}}),
      };
    }};},
    batch(statements) {
      sql.exec('BEGIN');
      try {
        const results=statements.map((s,i) => {
          if (failNext && i===2) throw Error('Simulated interrupted write');
          return s.run();
        });
        sql.exec('COMMIT');
        return results;
      } catch(error){sql.exec('ROLLBACK');throw error;}
    },
  };
  const seen = Object.fromEntries(Array.from({length:20_394}, (_,i) => ['x'.repeat(65)+i,1700000000000]));
  const jobs = Array.from({length:360}, (_,i) => ({id:String(i),status:i===0?'sending':'pending',text:'య'.repeat(400)+'📰'}));
  const data={primary:{seen:{},jobs,config:{enabled:true}},secondary:{seen,jobs:[],config:{enabled:false}}};
  const json=JSON.stringify(data);
  assert.ok(Buffer.byteLength(json)>2_000_000);
  sql.prepare('INSERT INTO news69_state(key,value) VALUES (?,?)').run('publishing:state',json);
  const old=publishingRecords(db,false), staged=publishingRecords(db,true);
  assert.equal(await old.mayHaveWork('secondary'),true);
  assert.deepEqual((await old.read()).data,data);
  failNext=true;
  await assert.rejects(staged.set(data,{onlyIfMatch:'1'}),/interrupted/);
  assert.equal(sql.prepare('SELECT count(*) n FROM news69_state').get().n,1);
  failNext=false;
  assert.deepEqual(await staged.set(data,{onlyIfMatch:'1'}),{modified:true});
  const detached=await staged.read();
  assert.equal(detached.detachedSnapshot,true);
  detached.data.primary.jobs[0].status='cancelled';
  detached.data.secondary.seen={};
  assert.deepEqual((await staged.read()).data,data);
  assert.equal(await staged.mayHaveWork('secondary'),false);
  assert.equal(await staged.mayHaveWork(null),true);
  assert.deepEqual((await old.read()).data,data);
  assert.ok(sql.prepare('SELECT MAX(length(CAST(value AS BLOB))) AS bytes FROM news69_state').get().bytes<750000);
  const previous=sql.prepare("SELECT SUM(version) n FROM news69_state WHERE key LIKE 'publishing:part:secondary-seen:%'").get().n;
  const first=structuredClone(data), second=structuredClone(data);
  first.primary.jobs[0].status='sent';second.primary.jobs[0].status='failed';
  const writes=await Promise.all([old.set(first,{onlyIfMatch:'2'}),staged.set(second,{onlyIfMatch:'2'})]);
  assert.equal(writes.filter(w=>w.modified).length,1);
  assert.deepEqual((await staged.read()).data,writes[0].modified?first:second);
  assert.equal(sql.prepare("SELECT SUM(version) n FROM news69_state WHERE key LIKE 'publishing:part:secondary-seen:%'").get().n,previous);
  const delivery=staged.deliveryStore('primary');
  const scoped=await delivery.getWithMetadata();
  assert.equal(scoped.data.secondary.jobs,undefined);
  assert.equal(scoped.data.primary.seen,undefined);
  const full=(await old.read()).data;
  scoped.data.primary.jobs[1].status='sent';
  full.primary.jobs[1].status='sent';
  assert.deepEqual(await delivery.setJSON('publishing:state',scoped.data,{onlyIfMatch:scoped.etag}),{modified:true});
  assert.deepEqual((await old.read()).data,full);
  assert.deepEqual(await delivery.setJSON('publishing:state',scoped.data,{onlyIfMatch:scoped.etag}),{modified:false});
  assert.equal(await staged.mayHaveWork('secondary'),false);
  assert.equal(await staged.mayHaveWork('primary'),true);
  assert.equal(sql.prepare("SELECT SUM(version) n FROM news69_state WHERE key LIKE 'publishing:part:secondary-seen:%'").get().n,previous);
  const last=await delivery.getWithMetadata();
  last.data.primary.jobs=[{status:'sending'}];
  await delivery.setJSON('publishing:state',last.data,{onlyIfMatch:last.etag});
  assert.equal(await staged.mayHaveWork(null),true);
  const receipt=await delivery.getWithMetadata();
  receipt.data.primary.jobs[0].status='uncertain';
  await delivery.setJSON('publishing:state',receipt.data,{onlyIfMatch:receipt.etag});
  assert.equal(await staged.mayHaveWork(null),false);
  const update=(await staged.read()).data;
  update.secondary.jobs.push({status:'pending'});
  await staged.set(update,{});
  assert.equal(await staged.mayHaveWork('secondary'),true);
  sql.prepare("UPDATE news69_state SET value=json_remove(value,'$.idle') WHERE key='publishing:state'").run();
  assert.equal(await staged.mayHaveWork('primary'),true);
  await old.set({primary:{seen:{},jobs:[]}}, {});
  assert.deepEqual((await staged.read()).data,{primary:{seen:{},jobs:[]}});
  assert.equal(sql.prepare("SELECT count(*) n FROM news69_state WHERE key LIKE 'publishing:part:secondary-%'").get().n,0);
  await staged.remove();
  assert.equal(await old.read(),null);
  sql.close();
});
