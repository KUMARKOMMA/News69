/* Run with node --test tests/news_alerts.test.cjs; no server or network needed. */
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const loaded = {exports:{}};
new Function('module', fs.readFileSync(path.join(__dirname,'../static/js/news_alerts.js'),'utf8'))(loaded);
const {createTracker} = loaded.exports;
const snapshot = (minute, ids, extra = {}) => ({cron_completed_at:`2026-11-06T08:${minute}:00Z`, items:ids.map(id=>({id,headline:id})),...extra});
test('first load, repeated refresh, unchanged news and older responses do not alert', () => {
 const t=createTracker();
 assert.deepEqual(t.observe(snapshot('00',['a']), 'all'), []);
 assert.deepEqual(t.observe(snapshot('00',['a','b']), 'all'), []);
 assert.deepEqual(t.observe(snapshot('05',['a']), 'all'), []);
 assert.deepEqual(t.observe(snapshot('00',['old']), 'all'), []);
 assert.deepEqual(t.observe(snapshot('10',['a','b','b']), 'all').map(x=>x.id), ['b']);
 assert.deepEqual(t.observe(snapshot('10',['a','b']), 'all'), []);
});
test('cached, partial, fallback and failed responses never seed or notify', () => {
 const t=createTracker();
 for (const extra of [{browser_cached:true},{archive_fallback:true},{refreshing:true},{status:'unavailable'}])
   assert.deepEqual(t.observe(snapshot('00',['a'],extra), 'all'), []);
 assert.deepEqual(t.observe(snapshot('05',['a','b']), 'all'), []);
 assert.deepEqual(t.observe({items:[{id:'x'}]},'all'), []);
 assert.equal(t.observe(snapshot('10',['a','b','c']),'all').length,1);
});
test('filter changes reset baseline and returning old stories do not count twice', () => {
 const t=createTracker();
 t.observe(snapshot('00',['a','b']), 'all');
 t.observe(snapshot('05',['b']), 'all');
 assert.deepEqual(t.observe(snapshot('10',['a','b']), 'all'), []);
 assert.deepEqual(t.observe(snapshot('15',['x']), 'banking'), []);
 t.reset();
 assert.deepEqual(t.observe(snapshot('20',['x','y']), 'banking'), []);
});

