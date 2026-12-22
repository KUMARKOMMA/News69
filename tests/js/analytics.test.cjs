/* Verify permission gating without making any Google requests. */
const vm=require('node:vm'),fs=require('node:fs'),assert=require('node:assert/strict');
const source=fs.readFileSync('static/js/analytics.js','utf8');
function setup(saved='',broken=false,path='/'){
 const nodes=new Map(),scripts=[],timers=new Map(),values=new Map([['news69:analytics-consent:v1',saved]]),listeners={};let timer=0;
 const get=id=>{if(!nodes.has(id))nodes.set(id,{hidden:true,dataset:{measurementId:'G-X67QQ3T58D'},textContent:'',handlers:{},addEventListener(name,fn){this.handlers[name]=fn;},focus(){}});return nodes.get(id);};
 const window={addEventListener(name,fn){listeners[name]=fn;}};
 const document={getElementById:get,referrer:'https://example.test/start?private=yes#ticket',cookie:'_ga=old; theme=dark',head:{append(script){scripts.push(script);}},createElement:()=>({})};
 vm.runInNewContext(source,{window,document,location:{pathname:path,hostname:'news69.onrender.com',href:'https://news69.onrender.com/?q=private#ticket'},URL,Date,encodeURIComponent,console,
  localStorage:{getItem(key){if(broken)throw Error();return values.get(key);},setItem(key,value){if(broken)throw Error();values.set(key,value);}},
  setTimeout(fn){timers.set(++timer,fn);return timer;},clearTimeout(id){timers.delete(id);}});
 return {get,scripts,window,timers,values,listeners,click:id=>get(id).handlers.click()};
}
let a=setup();assert.equal(a.scripts.length,1);assert.equal(a.get('analytics-consent').hidden,true);
a.click('analytics-reject');assert.equal(a.window['ga-disable-G-X67QQ3T58D'],true);assert.equal(a.get('analytics-consent').hidden,true);
a.click('analytics-preferences');assert.equal(a.get('analytics-consent').hidden,false);
a.click('analytics-allow');assert.equal(a.scripts.length,1);assert.match(a.scripts[0].src,/id=G-X67QQ3T58D/);
const config=a.window.dataLayer.find(x=>x[0]==='config')[2];assert.equal(config.page_location,'https://news69.onrender.com/');assert.equal(config.page_referrer,'https://example.test/start');assert.equal(config.allow_google_signals,false);
a.click('analytics-allow');assert.equal(a.scripts.length,1);a.click('analytics-reject');assert.equal(a.window['ga-disable-G-X67QQ3T58D'],true);
a=setup('granted');assert.equal(a.scripts.length,1);a.scripts[0].onload();assert.equal(a.timers.size,0);
a=setup('denied');assert.equal(a.scripts.length,0);assert.equal(a.get('analytics-consent').hidden,true);
a=setup('',true);assert.equal(a.scripts.length,1);a.click('analytics-reject');
assert.equal(a.window['ga-disable-G-X67QQ3T58D'],true);
assert.match(a.get('analytics-status').textContent,/this page only/);
a=setup('granted',false,'/admin');assert.equal(a.scripts.length,0);
console.log('Analytics checks passed: default on with browser opt-out, reject, repeat clicks, stored consent, blocked storage, URL redaction and admin exclusion.');
