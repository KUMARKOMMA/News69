const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { test } = require('node:test');

// Exercise the complete calendar collector, replacing storage and HTTP at their boundaries.
async function collect(mode) {
  const docs = new Map();
  const today = new Intl.DateTimeFormat('en-CA', {timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  let calls = 0;
  const context = vm.createContext({
    process:{env:{EARNINGS_SYMBOLS:'MSFT,AAPL'}},URL, snapshot:{events:[]},
    readJSON:async key=>docs.get(key),writeJSON:async (key,value)=>docs.set(key,value),
    fetchPublicPage:async raw=>{
      const url = new URL(raw);
      if (url.hostname === 'www.nseindia.in') return '[]';
      if (url.hostname !== 'api.nasdaq.com') throw Error('Publisher returned HTTP 503');
      calls++;
      const date = url.searchParams.get('date');
      if(mode==='offline' || mode==='partial' && date!==today) throw Error('Publisher returned HTTP 429');
      if(mode==='malformed') return '{}';
      const rows = mode!=='empty' && date===today ? [{symbol:'AAPL'},{symbol:'OTHER'}] : [];
      return JSON.stringify({data:{rows}});
    }
  });
  const source = readFileSync('netlify/functions/lib/events.mjs','utf8').replace(/^import .*;$/gm,'').replaceAll('export ','');
  vm.runInContext(source,context);
  const result = await context.getEvents(true);
  assert.equal(calls,14,'the fallback should be shared by all symbols');
  assert.equal(docs.get('market:events'),result);
  const sources = result.sources.filter(s=>s.region==='US');
  assert.equal(sources.length,2);
  assert.ok(sources.every(row=>row.primary_failure==='HTTP_503'));
  return {result,sources};
}

test('a failed or malformed calendar cannot report a successful empty window',async()=>{
  for (const mode of ['offline','malformed']) {
    const {sources} = await collect(mode);
    assert.ok(sources.every(row=>row.status==='unavailable' && row.days_checked===0));
    assert.equal(sources[0].fallback_failures[mode==='offline'?'HTTP_429':'InvalidCalendar'],14);
  }
});

test('a complete empty window differs from a failed query',async()=>{
  const {result,sources} = await collect('empty');
  assert.ok(sources.every(row=>row.status==='ok' && row.days_checked===14));
  assert.equal(result.events.length,0);
});

test('partial and complete Nasdaq responses recover only matching symbols',async()=>{
  for (const mode of ['partial','complete']) {
    const {result,sources} = await collect(mode);
    assert.equal(result.events.length,1);
    assert.equal(result.events[0].source,'Nasdaq');
    assert.equal(result.events[0].title,'AAPL earnings');
    assert.equal(sources[0].days_checked,mode==='partial'?1:14);
    assert.equal(sources[0].status,mode==='partial'?'partial':'ok');
  }
});
