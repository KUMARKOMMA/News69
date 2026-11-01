/* Exercise real DOM ordering logic with source recency updates and focus preservation. */
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const code=fs.readFileSync('static/js/app.js','utf8');
const buttons=['all','reuters','cnbc','nikkei','axios'].map((id,index)=>({dataset:{source:id,name:id},isConnected:true,
 nodes:{'.source-tab-time':{textContent:''},'.source-tab-newest':{hidden:true}},querySelector(q){return this.nodes[q];},focus(options){focused=this;focusOptions=options;}}));
let focused=buttons[2],focusOptions;
const container={children:[...buttons],scrollLeft:80,querySelectorAll(){return this.children;},contains(b){return buttons.includes(b);},append(...nodes){this.children=nodes;focused=null;this.scrollLeft=0;}};
const note={textContent:''};const context=vm.createContext({Date,Number,Object,Array,Infinity,
 document:{get activeElement(){return focused;}},$:id=>id==='news-source-tabs'?container:note,relativeTime:()=> '5m ago',formatTime:t=>t});
vm.runInContext(code.slice(code.indexOf('function sourceStoryTime('),code.indexOf('function renderSourceTabs(')),context);
const run=data=>{context.data=data;vm.runInContext('orderSourceTabs(data)',context);};
const order=()=>container.children.map(b=>b.dataset.source);
const map={reuters:'2026-10-31T11:00:00Z',cnbc:'2026-10-31T10:00:00Z',nikkei:null,axios:'2026-10-31T12:00:00Z'};
run({source_latest:map});assert.deepEqual(order(),['all','axios','reuters','cnbc','nikkei']);assert.equal(focused,buttons[2]);assert.equal(focusOptions.preventScroll,true);assert.equal(container.scrollLeft,80);
assert.equal(buttons[4].nodes['.source-tab-newest'].hidden,false);assert.equal(buttons[3].nodes['.source-tab-time'].textContent,'Story time unavailable');
run({source_latest:{...map,cnbc:'2026-11-01T01:00:00Z'}});assert.deepEqual(order(),['all','cnbc','axios','reuters','nikkei']);
run({source_latest:map,source:'reuters',items:[],source_counts:{reuters:0}});assert.equal(order()[1],'axios');
run({refreshing:true,updated_at:'2099-01-01T00:00:00Z'});assert.equal(order()[1],'axios');
run({source_latest:{reuters:null,cnbc:null,nikkei:null,axios:null}});assert.deepEqual(order(),['all','reuters','cnbc','nikkei','axios']);
run({source_latest:{reuters:'bad-date',cnbc:'2099-01-01T00:00:00Z',nikkei:null,axios:null}});assert.deepEqual(order(),['all','reuters','cnbc','nikkei','axios']);
run({source_latest:{...map,reuters:map.axios}});assert.deepEqual(order(),['all','reuters','axios','cnbc','nikkei']);
assert.equal(buttons.length,container.children.length);assert.equal(buttons[0],container.children[0]);
console.log('Source-order checks passed: All pinned, newest source next, focus/scroll retained, filters and check time ignored, ties and missing/invalid dates stable.');
