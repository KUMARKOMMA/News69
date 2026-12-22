/* Exercise real brief rendering: source facts, unavailable states and corrections. */
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const code=fs.readFileSync('static/js/app.js','utf8');
const cards=[];
function element(tag,cls='',text='') {
  return {tag,className:cls,textContent:text,dataset:{},children:[],attrs:{},
    append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;},
    setAttribute(k,v){this.attrs[k]=v;},
    querySelector(q){return this.children.find(n=>q==='h3'?n.tag==='h3':n.className===q.slice(1));}};
}
const context=vm.createContext({siteConfig:{rss_images_enabled:false},Map,Set,JSON,Date,element,
  document:{body:{dataset:{}},querySelectorAll:()=>cards},
  link:(url,text)=>({url,textContent:text}), sourceStoryTime:()=>0,
  relativeTime:()=> 'now',formatTime:t=>t});
vm.runInContext(code.slice(code.indexOf('function articleFingerprint('),code.indexOf('function queueArticleSummary(')),context);
vm.runInContext(code.slice(code.indexOf('function genuineSummary('),code.indexOf('const NEWS_BROWSER_CACHE')),context);
const item={id:'a'.repeat(20),url:'https://www.axios.com/example',headline:'Example headline',region:'US',source:'Axios',summary:'',summary_kind:'unavailable'};
const make=item=>{context.item=item;const card=vm.runInContext('storyCard(item)',context);cards.push(card);return card;};
const paint=result=>{context.result=result;vm.runInContext('paintArticleSummary(item.id,result)',context);};
let card=make(item);
assert.equal(card.dataset.needsSummary,'true');
assert.equal(card.querySelector('.story-summary').attrs['aria-busy'],'true');
const literal='<img src=x onerror=alert(1)> Source facts only.';
paint({status:'ok',summary:literal,summary_kind:'article_extract',source_url:item.url});
assert.equal(card.querySelector('.story-summary').textContent,literal);
assert.equal(card.querySelector('.story-summary').attrs['aria-busy'],'false');
assert.equal(card.querySelector('.summary-provenance').textContent,'Brief extracted from original article');
paint({status:'unavailable'});
assert.equal(card.querySelector('.story-summary').textContent,'Summary unavailable. Read the original article for details.');
cards.length=0;
card=make({...item,summary:'Publisher reports confirmed earnings and a revised sales forecast.',summary_kind:'publisher_excerpt'});
paint({status:'unavailable'});
assert.equal(card.querySelector('.story-summary').textContent,context.item.summary);
assert.equal(card.querySelector('.summary-provenance').textContent,'Publisher summary');
const before=vm.runInContext('articleFingerprint(item)',context);
context.item={...context.item,updated_at:'2026-11-03T10:00:00Z'};
assert.notEqual(vm.runInContext('articleFingerprint(item)',context),before);
console.log('Article briefs passed: source labels, literal text rendering, missing-content fallback, excerpt retention, correction invalidation.');
