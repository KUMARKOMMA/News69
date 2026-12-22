const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
const code = fs.readFileSync('static/js/app.js', 'utf8');
let version = 'old', calls = 0, checks = 0;
const panel = {hidden:false};
const state = {news:{cache:{updated_at:'old'}}, requests:{}, source:'reuters', region:'India', query:'bank'};
const context = vm.createContext({state, document:{hidden:false, dispatchEvent(){}}, CustomEvent:class {}, siteConfig:{}, receivedNewsVersion:null, navigator:{onLine:true}, $:()=>panel,
  AbortController, setTimeout, clearTimeout,
  fetch:async()=>{checks++; return {ok:true,json:async()=>({version})};},
  refreshNews:async()=>{calls++; state.news.cache.updated_at=version;}});
vm.runInContext('let historyView=false;\n'+code.slice(code.indexOf('let newsVersionPending'),code.indexOf('function poll()')), context);
(async()=>{
  await vm.runInContext('checkNewsVersion()',context); assert.equal(calls,0);
  version='fresh'; await vm.runInContext('checkNewsVersion()',context); assert.equal(calls,1);
  await vm.runInContext('checkNewsVersion()',context); assert.equal(calls,1);
  assert.equal(state.source,'reuters'); assert.equal(state.region,'India'); assert.equal(state.query,'bank');
  panel.hidden=true; await vm.runInContext('checkNewsVersion()',context); assert.equal(checks,3);
  panel.hidden=false; context.document.hidden=true; await vm.runInContext('checkNewsVersion()',context); assert.equal(checks,3);
  context.document.hidden=false; vm.runInContext('historyView=true',context);
  await vm.runInContext('checkNewsVersion()',context); assert.equal(checks,3);
  vm.runInContext('historyView=false',context); context.fetch=async()=>{throw Error('offline');};
  await vm.runInContext('checkNewsVersion()',context); assert.equal(calls,1);
  console.log('News update checks passed: changed cache refreshes, filters retained, inactive/history skipped, failures tolerated.');
})().catch(error=>{console.error(error);process.exitCode=1;});
