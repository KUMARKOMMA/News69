/* Run with node --test tests/tab_themes.test.cjs; verify theme restoration without data calls. */
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const source=fs.readFileSync(require('node:path').join(__dirname,'../static/js/tab_themes.js'),'utf8');
function fixture(enabled=true,reduced=false){
 const events={},classes=new Set(),panels=new Map(),tabs=[];let observer;
 const classList=()=>{const values=new Set();return {add:k=>values.add(k),remove:k=>values.delete(k),contains:k=>values.has(k)}};
 for(const id of ['news','markets','assets','horizon','weekly','telegram','contact']){
  const panel={dataset:{},classList:classList(),offsetWidth:100};panels.set('panel-'+id,panel);
  tabs.push({id:'tab-'+id,selected:id==='news',getAttribute(k){return k==='aria-selected'?String(this.selected):'panel-'+id;}});
 }
 const body={dataset:{site:JSON.stringify({tab_themes_enabled:enabled})},classList:{toggle(k,on){if(on)classes.add(k);else classes.delete(k)}}};
 const document={body,querySelectorAll:selector=>selector.startsWith('.dashboard-tabs')?tabs:[...panels.values()].filter(p=>p.classList.contains('tab-theme-enter')),getElementById:id=>panels.get(id),addEventListener:(k,f)=>events[k]=f};
 vm.runInNewContext(source,{document,window:{matchMedia:()=>({matches:reduced})},MutationObserver:class{constructor(f){observer=f}observe(){}}});
 return {body,classes,panels,policy:v=>events['news69:tab-themes']({detail:v}),select(id){tabs.forEach(t=>t.selected=t.id==='tab-'+id);observer(tabs.filter(t=>t.selected).map(target=>({target})));}};
}
test('all tab themes follow existing navigation; restoring clears every override',()=>{
 const f=fixture();assert.ok(f.classes.has('tab-themes'));
 for(const id of ['markets','assets','horizon','weekly','telegram','contact']){f.select(id);assert.equal(f.body.dataset.tabTheme,id)}
 f.policy(false);assert.ok(!f.classes.has('tab-themes'));
 assert.ok([...f.panels.values()].every(p=>!p.classList.contains('tab-theme-enter')));
 f.select('assets');assert.ok(!f.classes.has('tab-themes'));
 f.policy(true);assert.ok(f.classes.has('tab-themes'));assert.equal(f.body.dataset.tabTheme,'assets');
});
test('saved original mode stays original and reduced motion prevents animation',()=>{
 const f=fixture(false);f.select('horizon');assert.ok(!f.classes.has('tab-themes'));
 f.policy('true');assert.ok(!f.classes.has('tab-themes'));
 const r=fixture(true,true);r.select('assets');assert.ok(!r.panels.get('panel-assets').classList.contains('tab-theme-enter'));
});
