const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const code=fs.readFileSync('static/js/news_seen.js','utf8');
function setup(saved, blocked=false){
 let badge, callback, mutation; const pending=new Map();let serial=0;let stored=saved;
 const card={dataset:{articleId:'a'.repeat(20)},isConnected:true,getClientRects:()=>[{}],querySelector:()=>badge};
 card.querySelector=q=>q==='.news-meta'?{append:n=>{badge=n;}}:badge;
 const document={hidden:false,getElementById:()=>({querySelectorAll:()=>[card]}),createElement:()=>({remove(){badge=null;}}),addEventListener(){}};
 vm.runInNewContext(code,{document,Date,Map,Set,Object,JSON,Number,
 localStorage:{getItem(){if(blocked)throw Error();return stored;},setItem(k,v){stored=v;}},
 IntersectionObserver:class{constructor(cb){callback=cb;}observe(){}unobserve(){}},
 MutationObserver:class{constructor(cb){mutation=cb;}observe(){}},
 setTimeout:(f,delay)=>{assert.equal(delay,5000);pending.set(++serial,f);return serial;},clearTimeout:id=>pending.delete(id)});
 return {card,document,get badge(){return badge;},get stored(){return stored;},visible:r=>callback([{target:card,isIntersecting:r>0,intersectionRatio:r}]),tick:()=>{for(const f of [...pending.values()])f();pending.clear();},scan:()=>mutation()};
}
let x=setup(null);assert.equal(x.badge.textContent,'NEW');x.visible(.2);x.tick();assert.ok(x.badge);
x.visible(.8);x.visible(0);x.tick();assert.ok(x.badge); // Scrolling past cancels the dwell timer.
x.visible(.8);x.tick();assert.equal(x.badge,null);assert.ok(JSON.parse(x.stored)[x.card.dataset.articleId]);
assert.equal(setup(x.stored).badge,undefined); // Refresh retains seen status.
x=setup(null);x.document.hidden=true;x.visible(1);x.tick();assert.ok(x.badge);
x=setup(null,true);x.visible(1);x.tick();assert.equal(x.badge,null);x.scan();assert.equal(x.badge,null);
console.log('Seen checks passed: visibility, dwell cancellation, hidden page, persistence and blocked storage.');
