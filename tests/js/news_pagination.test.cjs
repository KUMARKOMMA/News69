/* Exercise the production renderers and archive requests without external feeds. */
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const assert=require('node:assert/strict');
const source=readFileSync('static/js/app.js','utf8');
const nodes=new Map();
const $=id=>{if(!nodes.has(id))nodes.set(id,{children:[],value:'',hidden:false,disabled:false,textContent:'',append(...v){this.children.push(...v);},replaceChildren(...v){this.children=v;},setAttribute(){}});return nodes.get(id);};
const calls=[];
let fail=false;
const context=vm.createContext({$,NEWS_PAGE_SIZE:7,state:{newsPage:1,weeklyPage:1,lastPoll:{}},
  element:()=>({children:[],append(...v){this.children.push(...v);}}),link:()=>({}),publicationTimestamp:()=>({}),formatTime:()=>'',
  storyCard:item=>item,watchArticleSummaries(){},loading(node){node.replaceChildren('loading');},empty(node){node.replaceChildren('empty');},
  AbortController,URLSearchParams,location:{hash:""},setTimeout,clearTimeout,Date,Number,Math,
  fetch:async url=>{calls.push(new URL(url,'https://example.test').searchParams);if(fail)throw Error('offline');const params=calls.at(-1),offset=Number(params.get('offset'));return {ok:true,json:async()=>({as_of:'snapshot',total:15,publishers:[],items:Array.from({length:Math.min(7,15-offset)},(_,i)=>({headline:'story '+(offset+i),region:'US',source:'Test',url:'https://example.test/'+i}))})};}
});
const run=code=>vm.runInContext(code,context);
function fn(start,end){return source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));}
run("let historySnapshot='',historyPage=1,historyTotal=0,historyBusy=false,historySerial=0,historyController;");
run("let extraNewsBatch=null, revealedStoryId=null;");
run(fn('function sharedStoryFromLocation()', 'async function loadNewsBatch('));
run(fn('function drawNews() {','function renderEvents('));
run(fn('function drawWeeklyNews() {','for (const [id,step] of'));
run(fn('function renderHistoryPageNumbers(',"for(const id of ['history-from'"));
run('state.news={items:Array.from({length:15},(_,id)=>({id})),total:15};drawNews();');
assert.equal($('news-list').children.length,7);assert.equal($('news-previous').disabled,true);assert.equal($('news-next').disabled,false);
run('state.newsPage=2;drawNews();');assert.equal($('news-list').children[0].id,7);assert.equal($('news-list').children.length,7);
run('state.newsPage=3;drawNews();');assert.equal($('news-list').children.length,1);assert.equal($('news-next').disabled,true);
run('state.news={items:[{id:20}],total:1};drawNews();');assert.equal(run('state.newsPage'),1);
run('state.news={items:[],total:0};drawNews();');assert.equal($('news-pagination').hidden,true);
run('state.weekly={items:Array.from({length:15},(_,id)=>({id}))};state.weeklyPage=3;drawWeeklyNews();');assert.equal($('weekly-news').children.length,1);assert.equal($('weekly-next').disabled,true);
(async()=>{
  await run('loadHistory()');assert.equal(calls.at(-1).get('limit'),'7');assert.equal(calls.at(-1).get('offset'),'0');assert.equal(calls.at(-1).has('as_of'),false);assert.equal($('history-list').children.length,7);
  await run('loadHistory(2,true)');assert.equal(calls.at(-1).get('offset'),'7');assert.equal(calls.at(-1).get('as_of'),'snapshot');assert.equal($('history-list').children.length,7);
  await run('loadHistory(3,true)');assert.equal($('history-list').children.length,1);assert.equal($('history-next').disabled,true);
  await run('loadHistory(1,true)');assert.equal(calls.at(-1).get('as_of'),'snapshot');assert.equal($('history-previous').disabled,true);
  fail=true;await run('loadHistory(2,true)');assert.equal(run('historyPage'),1);assert.equal($('history-list').children.length,7);assert.match($('history-notice').textContent,/Could not load/);
  fail=false;$('history-region').value='India';await run('loadHistory()');assert.equal(calls.at(-1).get('region'),'India');assert.equal(calls.at(-1).get('offset'),'0');assert.equal(calls.at(-1).has('as_of'),false);
  console.log('Pagination checks passed: 7/7/1 pages, empty/clamped results, weekly pages, archive snapshot, reset and failed navigation.');
})().catch(error=>{console.error(error);process.exitCode=1;});

