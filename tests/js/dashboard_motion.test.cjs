const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const code=fs.readFileSync('static/js/dashboard_motion.js','utf8');
let reduced=false,change,visibility,frames=[],animations=[],observers=[];
const preference={get matches(){return reduced;},addEventListener:(event,fn)=>change=fn};
const card={querySelector:q=>q==='h3 a'?{href:'/story'}:null,dataset:{articleId:'one'},getAnimations:()=>[],animate:(keys,options)=>{
 const a={keys,options,cancel(){this.cancelled=true;this.oncancel?.();}};animations.push(a);return a;
}};
const host={id:'news-list',cards:[card],getClientRects:()=>[{}],querySelectorAll(){return this.cards;}};
const panel={hidden:false,contains:n=>n===host};
const document={hidden:false,getElementById:id=>id==='news-list'?host:id==='panel-news'?panel:null,
 querySelectorAll:()=>[{getAttribute:()=> 'panel-news'}],addEventListener:(event,fn)=>visibility=fn};
vm.runInNewContext(code,{window:{matchMedia:()=>preference},document,Set,Map,
 MutationObserver:class{constructor(fn){this.fn=fn;observers.push(this);}observe(node){this.node=node;}},
 requestAnimationFrame:fn=>{frames.push(fn);return 1;}});
const flush=()=>{for(const f of frames.splice(0))f();};
flush();assert.equal(animations.length,1);assert.equal(animations[0].options.duration,140);
observers.find(o=>o.node===host).fn();flush();assert.equal(animations.length,1); // Same polling result stays still.
card.dataset.articleId='two';observers.find(o=>o.node===host).fn();flush();assert.equal(animations.length,2);
reduced=true;change();assert.ok(animations.every(a=>a.cancelled));
card.dataset.articleId='three';observers[0].fn();flush();assert.equal(animations.length,2);
reduced=false;card.dataset.articleId='four';observers.find(o=>o.node===panel).fn();flush();assert.equal(animations.length,3);
document.hidden=true;visibility();assert.ok(animations[2].cancelled);
const app=fs.readFileSync('static/js/app.js','utf8');
const renderer=app.slice(app.indexOf('function renderTelegramPosts()'),app.indexOf('let telegramLoad ='));
for(const clutter of ['telegram-avatar','telegram-post-details','Auto-delete ','Media attached'])assert.ok(!renderer.includes(clutter));
assert.ok(renderer.includes('card.dataset.expiresAt'));assert.ok(renderer.includes('post.expires_at'));
assert.ok(renderer.includes("render('telegram-page-numbers'"));assert.ok(renderer.includes('Read more'));
console.log('Motion checks passed: identity changes, polling deduplication, tab transitions, reduced motion, hidden pages and retained expiry/pagination.');
