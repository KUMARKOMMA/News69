/* Exercise request selection and Telegram version checks without live requests. */
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const source=fs.readFileSync('static/js/app.js','utf8');
const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,{hidden:true,textContent:'',setAttribute(){}});return nodes.get(id);};
const calls=[];const ctx=vm.createContext({$,navigator:{onLine:true},Promise,historyView:false,
 refreshNews:()=>calls.push('news'),refreshQuotes:()=>calls.push('quotes'),refreshEvents:()=>calls.push('events'),refreshWeekly:()=>calls.push('weekly'),refreshTelegram:()=>calls.push('telegram'),loadHistory:()=>calls.push('history'),requestData:()=>{},renderSummary(){}});
vm.runInContext(source.slice(source.indexOf('async function refreshAll('),source.indexOf('function applyFilters(')),ctx);
(async()=>{
 $('panel-news').hidden=false;await ctx.refreshAll();assert.deepEqual(calls,['news']);
 calls.length=0;$('panel-news').hidden=true;$('panel-telegram').hidden=false;await ctx.refreshAll();assert.deepEqual(calls,['telegram']);
 calls.length=0;$('panel-telegram').hidden=true;$('panel-assets').hidden=false;await ctx.refreshAll();assert.deepEqual(calls,['quotes']);
 assert(!source.includes('setTimeout(preloadPanels'));
 const requests=[];const telegramCtx=vm.createContext({$,Date,Number,Array,AbortController,setTimeout,clearTimeout,
 telegramPending:false,telegramLastPoll:0,telegramPage:1,telegramVersion:'same',telegramNote:'',telegramPostTime:v=>v,
 updateTelegramCountdown(){},renderTelegramPosts(){},
 fetch:async url=>{requests.push(url);return {ok:true,json:async()=>({status:'ok',version:'same',updated_at:'now'})}},
 conditionalFeed:async url=>{requests.push(url);return {response:{ok:true},data:{status:'ok',version:'new',page:2,total:15,items:[]}}}});
 vm.runInContext(source.slice(source.indexOf('let telegramLoad ='),source.indexOf("$('refresh-telegram').addEventListener")),telegramCtx);
 const first=telegramCtx.refreshTelegram(false);
 assert.equal(first,telegramCtx.refreshTelegram(false));
 await first;assert.deepEqual(requests,['/api/telegram']);
 assert.equal(telegramCtx.telegramVersion,'new');
 requests.length=0;await telegramCtx.refreshTelegram(true,2);
 assert.deepEqual(requests,['/api/telegram']);assert.equal(telegramCtx.telegramPage,2);
 console.log('PASS: active tabs, hidden panels stay idle, shared in-flight Telegram read');
})().catch(e=>{console.error(e);process.exitCode=1});
