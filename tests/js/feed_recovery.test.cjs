const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync('netlify/functions/lib/news.mjs', 'utf8')
  .replace(/^import .*;$/gm, '').replace(/^export /gm, '');
const google = 'https://news.google.com/rss/search?q=site%3Areuters.com%2Fbusiness+when%3A7d&hl=en-US';
const direct = 'https://www.moneycontrol.com/rss/marketreports.xml';
const sources = [
  { id: 'reuters', url: google, via_google: true },
  { id: 'moneycontrol', url: direct, fallback_url: google.replace('reuters', 'moneycontrol') },
  { id: 'other', url: google }
];

test('slow feeds recover without additional requests or stale status resets', async () => {
  let calls, errors;
  let old = {
    sources: sources.map(x => ({ id: x.id, consecutive_failures: 18, last_success_at: new Date().toISOString() })),
    items: sources.map(x => ({ source_id: x.id }))
  };
  const ctx = vm.createContext({
    XMLParser: class {}, DEFAULT_SOURCES: sources, URL, console,
    readJSON: async key => key === 'news:current' ? old : null,
    writeJSON: async () => {}, enqueuePublishing: async () => {},
    fetchFeed: async (...args) => {
      calls.push(args);
      const error = errors.shift();
      if (error) throw error;
      return 'rss';
    }
  });
  vm.runInContext(source + '\narchive = async () => {}; itemsFromXml = (_, s) => [{source_id:s.id}];', ctx);
  async function run(queue = []) {
    calls = [];
    errors = queue;
    return ctx.collectNews();
  }
  const http = new Error('Publisher returned HTTP 403');
  const timeout = new DOMException('slow', 'TimeoutError');
  const recovered = await run([null, http, null]);
  assert.equal(recovered.status, 'ok');
  assert.equal(calls.length, 4);
  assert.deepEqual(calls[0], [google.replace('7d','1d'), 12000]);
  assert.deepEqual(calls[1], [direct, 12000]);
  assert.deepEqual(calls[2], [google, undefined]);
  assert.match(calls[3][0], /1d/);
  assert.equal(recovered.sources[1].primary_failure, 'HTTP_403');
  const failed = await run([timeout, http, null, timeout]);
  assert.equal(failed.status, 'degraded');
  assert.equal(failed.sources[1].failure_reason, 'TimeoutError');
  assert.equal(failed.sources[1].primary_failure, 'HTTP_403');
  assert.equal(failed.items.filter(x => x.stale).length, 2);
  old = recovered;
  await run();
  assert.equal(calls.length, 3);
  assert.match(calls[0][0], /1d/);
  old.sources[0].consecutive_failures = 4;
  old.sources[0].last_success_at = '2020-01-01T00:00:00Z';
  const expired = await run([http]);
  assert.equal(calls[0][0], google);
  assert.equal(expired.items.some(x => x.source_id === 'reuters'), false);
});

function feedFixture(config, fetchFeed) {
  let now = Date.parse('2026-12-22T10:00:00Z'), saved;
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  const ctx = vm.createContext({
    XMLParser: require('fast-xml-parser').XMLParser, createHash: require('node:crypto').createHash,
    DEFAULT_SOURCES:config, URL, Date:Clock, fetchFeed, sectorsFor:()=>[],
    readJSON: async key => key === 'news:current' ? saved : null,
    writeJSON: async (key, data) => { assert.equal(key, 'news:current'); saved = data; },
    enqueuePublishing: async () => {}
  });
  vm.runInContext(source + '\narchive = async () => {};', ctx);
  return {ctx, advance: minutes => { now += minutes * 60000; }};
}
const xml = (...items) => '<rss version="2.0"><channel>' + items.join('') + '</channel></rss>';
const entry = (id, title, date, source = '') => '<item><title>' + title + '</title><link>https://example.test/' + id +
  '</link>' + (date ? '<pubDate>' + date + '</pubDate>' : '') + source + '</item>';

test('known old and future dates stay out of Latest, missing and unreadable dates remain honest', () => {
  const {ctx} = feedFixture([]);
  const raw = xml(entry('old','Old','2026-12-12T11:00:00Z'), entry('invalid','Unknown','not a date'),
    entry('none','None'), entry('future','Future','2026-12-23T10:00:00Z'),
    entry('boundary','Exactly seven days','2026-12-15T10:00:00Z'),
    entry('edit','Updated only',null,'<updated>2026-12-22T09:00:00Z</updated>'));
  const parsed = ctx.itemsFromXml(raw, {id:'a'});
  assert.deepEqual(Array.from(parsed, x => x.date_status), ['invalid','missing','published','missing']);
  assert.equal(parsed[0].published_at, null);
  assert.equal(parsed[1].collected_at, '2026-12-22T10:00:00.000Z');
  assert.equal(parsed[3].published_at, null);
  assert.equal(parsed[3].updated_at, '2026-12-22T09:00:00.000Z');
  const weekly = ctx.itemsFromXml(raw, {id:'a'}, {publishedAfter:Date.parse('2026-12-10'),publishedBefore:Date.parse('2026-12-14')});
  assert.deepEqual(Array.from(weekly, x => x.headline), ['Old']);
});

test('canonical links, equivalent headlines and Google suffixes collapse without merging price changes', () => {
  const {ctx} = feedFixture([]);
  const items = ctx.uniqueStories([
    {headline:'Markets move +10%',url:'https://example.test/a/?utm_medium=social#one'},
    {headline:'Rewritten headline',url:'https://example.test/a?fbclid=foo'},
    {headline:'Markets move +10% - Reuters',url:'https://example.test/b',delivery:'google_news'},
    {headline:'Markets move -10%',url:'https://example.test/c'},
    {headline:'Markets move +20%',url:'https://example.test/d'}
  ]);
  assert.equal(items.length, 3);
});

test('two failed checks pause the provider, keep the last successful time and recover without bursts', async () => {
  let failed = false;
  const calls = [];
  const {ctx,advance} = feedFixture([{...sources[0],name:'Reuters',publisher_domain:'reuters.com'}], async url => {
    calls.push(url);
    if (failed) throw Error('Publisher returned HTTP 503');
    return xml(entry('a','Test','2026-12-22T09:30:00Z','<source url="https://reuters.com">Reuters</source>'));
  });
  const good = await ctx.collectNews();
  failed = true;
  advance(5);
  const first = await ctx.collectNews();
  assert.equal(first.items[0].stale, true);
  advance(5);
  const second = await ctx.collectNews();
  assert.equal(second.sources[0].retry_after_seconds, 600);
  assert.match(calls[2], /1d/);
  advance(5);
  const paused = await ctx.collectNews();
  assert.equal(calls.length, 3);
  assert.equal(paused.sources[0].consecutive_failures, 2);
  assert.equal(paused.sources[0].last_success_at, good.sources[0].last_success_at);
  assert.equal(paused.sources[0].retry_after_seconds, 300);
  failed = false;
  advance(5);
  const next = await ctx.collectNews();
  assert.equal(next.sources[0].consecutive_failures, 0);
  assert.equal(next.items[0].stale, false);
  assert.equal(calls.length, 4);
  for (let i=0; i<3; i++) { advance(5); await ctx.collectNews(); }
  assert.match(calls.at(-1), /7d/);
  failed = true;
  advance(1441);
  assert.equal((await ctx.collectNews()).items.length, 0);
});

test('a working Moneycontrol backup keeps its own status while direct failures back off and recover', async () => {
  const calls = [];
  let working = false;
  const {ctx,advance} = feedFixture([{...sources[1], name:'Moneycontrol', publisher_domain:'moneycontrol.com'}], async url => {
    calls.push(url);
    if (url === direct && !working) return xml(entry('old','Old','2026-11-22T09:30:00Z'));
    return xml(entry('mc','Moneycontrol story','2026-12-22T09:30:00Z','<source url="https://www.moneycontrol.com">Moneycontrol</source>'));
  });
  await ctx.collectNews();
  advance(5);
  const second = await ctx.collectNews();
  assert.equal(second.sources[0].primary_failure, 'NoRecentEntries');
  assert.equal(second.sources[0].primary_failures, 2);
  advance(5);
  const fallback = await ctx.collectNews();
  assert.equal(fallback.sources[0].delivery, 'google_news');
  assert.equal(fallback.sources[0].primary_failures, 2);
  assert.equal(calls.length, 5);
  working = true;
  advance(5);
  const recovered = await ctx.collectNews();
  assert.equal(recovered.sources[0].delivery, 'direct');
  assert.equal(recovered.sources[0].primary_failure, undefined);
  assert.equal(calls.length, 6);
});

test('recovery validates recent business listings, ignores unrelated URLs and avoids publishing old stories',async()=>{
  const calls=[];
  const src={...sources[1],name:'Moneycontrol',publisher_domain:'moneycontrol.com'};
  const row=(url,stamp)=>'<url><loc>'+url+'</loc><news:news><news:publication><news:language>en</news:language></news:publication>'+
    '<news:publication_date>'+stamp+'</news:publication_date><news:title><![CDATA[Story '+stamp+']]></news:title></news:news></url>';
  const business='https://www.moneycontrol.com/news/business/';
  const {ctx,advance}=feedFixture([src],async url=>{
    calls.push(url);
    if(url===direct) return xml(entry('a','Expiring','2024-04-23T01:00:00Z'));
    if(url===src.fallback_url) throw Error('Publisher returned HTTP 503');
    assert.equal(url,'https://www.moneycontrol.com/news/news-sitemap.xml');
    return '<urlset>'+row(business+'new','2026-12-22T10:04:00Z')+
      row(business+'older','2026-12-22T08:00:00Z')+row(business+'expired','2024-04-23T01:00:00Z')+
      row('https://example.org/?'+business,'2026-12-22T10:03:00Z')+'</urlset>';
  });
  assert.equal((await ctx.collectNews()).status,'unavailable');
  advance(5);
  const result=await ctx.collectNews();
  assert.equal(result.status,'ok');
  assert.equal(result.items.length,2);
  assert.equal(result.items[0].archive_only,undefined);
  assert.equal(result.items[1].archive_only,true);
  assert.equal(result.sources[0].route,'business_map');
  assert.equal(result.sources[0].delivery,'sitemap');
  assert.equal(result.items[0].delivery,'sitemap');
  advance(5);
  assert.equal((await ctx.collectNews()).status,'ok');
  assert.equal(calls.length,4);
});

test('a prolonged Reuters 503 rotates the stock Google query only',()=>{
  const {ctx}=feedFixture([]);
  const stock={...sources[0],url:google+'&gl=US&ceid=US%3Aen'};
  const prior={consecutive_failures:24,failure_reason:'HTTP_503'};
  const plan=ctx.news69FeedPlan(stock,prior);
  assert.match(plan.primary,/markets\+OR\+economy/);
  const ok={route:'business_query', compact_successes:1};
  assert.equal(ctx.news69FeedPlan(stock,ok).primary,plan.primary);
  assert.equal(ctx.news69FeedPlan(stock,{...ok,compact_successes:6}).primary,stock.url);
  assert.equal(plan.fallback,null);
  const custom='https://example.org/approved';
  assert.equal(ctx.news69FeedPlan({...stock,url:custom},prior).primary,custom);
});

test('a sitemap response distinguishes HTML, missing listings and old news', () => {
  const {ctx}=feedFixture([]);
  const src={id:'moneycontrol',url:'https://www.moneycontrol.com/news/news-sitemap.xml'};
  const reason=raw=>{
    try { ctx.itemsFromXml(raw,src); } catch(error) { return ctx.news69FeedFailure(error); }
  };
  assert.equal(reason('<!doctype html><html><title>Temporarily unavailable</title></html>'),'UnexpectedHtml');
  assert.equal(reason('no xml'),'InvalidSitemap');
  assert.equal(reason('<urlset></urlset>'),'MissingBusinessListings');
  const xml='<urlset><url xmlns="urn:fixture"><loc>https://www.moneycontrol.com/news/business/a</loc>'+
    '<news:news><news:publication><news:language>en-IN</news:language></news:publication>'+
    '<news:publication_date>2026-12-22T09:59:00Z</news:publication_date><news:title>Valid headline</news:title></news:news></url></urlset>';
  assert.equal(ctx.itemsFromXml(xml,src).length,1);
  assert.equal(reason(xml.replace('2026-12-22','2024-12-22')),'NoRecentEntries');
  assert.equal(reason(xml.replace('en-IN','fr')),'MissingBusinessListings');
});

test('Moneycontrol can use the Indian edition in the existing retry slot only',()=>{
  const {ctx}=feedFixture([]);
  const src={...sources[1],fallback_url:'https://news.google.com/rss/search?q=site%3Amoneycontrol.com%2Fnews%2Fbusiness+when%3A7d&hl=en-US&gl=US&ceid=US%3Aen'};
  const prev={route:'business_map',status:'unavailable',failure_reason:'HTTP_503',consecutive_failures:9};
  const plan=ctx.news69FeedPlan(src,prev);
  assert.equal(plan.primary,'https://www.moneycontrol.com/news/news-sitemap.xml');
  assert.match(plan.fallback,/when%3A1d&hl=en-IN&gl=IN&ceid=IN%3Aen$/);
  assert.equal(ctx.news69FeedPlan(src,{}).fallback,src.fallback_url);
  const custom='https://example.org/owner.xml';
  assert.equal(ctx.news69FeedPlan({...src,fallback_url:custom},prev).fallback,custom);
  assert.equal(ctx.news69FeedPlan({...src,url:custom},prev).primary,custom);
});

test('large RSS reuses a complete page only after a fresh identical response',async()=>{
  const src={id:'axios',url:'https://api.axios.com/feed/',name:'Axios',region:'US'};
  const raw=xml(...Array.from({length:60},(_,i)=>entry(i,'Story '+i,'2026-12-22T09:00:00Z',
    '<description>'+'x'.repeat(1900)+'</description>')));
  let body=raw,calls=0;
  const {ctx,advance}=feedFixture([src],async()=>{calls++;if(!body)throw Error('Publisher returned HTTP 503');return body});
  let parses=0;
  const parse=ctx.itemsFromXml;
  ctx.itemsFromXml=(...args)=>{parses++;return parse(...args)};
  const a=await ctx.collectNews();
  assert.equal(a.items.length,60);
  advance(5);
  const b=await ctx.collectNews();
  assert.equal(parses,1);
  assert.equal(calls,2);
  assert.equal(b.sources[0].parsed_at,a.sources[0].parsed_at);
  assert.notEqual(b.sources[0].last_success_at,a.sources[0].last_success_at);
  b.items.pop();
  advance(5);
  await ctx.collectNews();
  assert.equal(parses,2);
  body=raw.replace('Story 0','Changed headline');
  advance(5);
  assert.equal((await ctx.collectNews()).items[0].headline,'Changed headline');
  assert.equal(parses,3);
  src.region='India';
  advance(5);
  assert.equal((await ctx.collectNews()).items[0].region,'India');
  assert.equal(parses,4);
  advance(60);
  await ctx.collectNews();
  assert.equal(parses,5);
  body=null;
  advance(5);
  const bad=await ctx.collectNews();
  assert.equal(bad.sources[0].status,'unavailable');
  assert.ok(bad.items.every(i=>i.stale));
  body=raw;
  advance(5);
  assert.equal((await ctx.collectNews()).items[0].stale,false);
  assert.equal(parses,6);
});
