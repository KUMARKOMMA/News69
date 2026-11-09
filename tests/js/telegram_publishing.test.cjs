const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const elements=new Map();
function node(){return {value:'',checked:false,disabled:false,hidden:false,children:[],events:{},
 addEventListener(k,f){this.events[k]=f;},append(...items){this.children.push(...items);},replaceChildren(...items){this.children=items;},
 querySelectorAll(){return this.children.flatMap(n=>n.children||[]).filter(n=>n.type==='checkbox'&&n.checked);}};}
const get=id=>{if(!elements.has(id))elements.set(id,node());return elements.get(id);};
const state={config:{revision:3,enabled:false,channel:'news69k',format:'individual',region:'All',include_brief:true,publishers:[]},delivery_unlocked:false,counts:{},history:[]};
const calls=[];const api=async(path,options)=>{calls.push({path,options});if(!options)return state;const body=JSON.parse(options.body);return body.action==='preview'?{text:'<b>Literal publisher content</b>'}:body.action==='check'?{note:'Verified'}:state;};
const ctx=vm.createContext({document:{getElementById:get,createElement:node,addEventListener(){}},config:{sources:[{id:'publisher',name:'Publisher',enabled:true}]},api,Date,JSON,Object,window:{confirm:()=>true}});
vm.runInContext(fs.readFileSync('static/js/telegram_publishing.js','utf8'),ctx);
(async()=>{
 await ctx.loadPublishing();assert.equal(get('publishing-enabled').checked,false);assert.match(get('publishing-status').textContent,/locked/);
 await get('publishing-form').events.submit({preventDefault(){}});
 const save=calls.find(c=>c.options&&JSON.parse(c.options.body).action==='settings');
 assert.equal(JSON.parse(save.options.body).config.revision,3);assert.equal(JSON.parse(save.options.body).config.enabled,false);
 await get('publishing-preview').events.click();assert.equal(get('publishing-preview-text').textContent,'<b>Literal publisher content</b>');
 get('publishing-source-mode').value='selected';const before=calls.length;
 await get('publishing-form').events.submit({preventDefault(){}});assert.equal(calls.length,before);assert.match(get('publishing-status').textContent,/Select at least one/);
 state.destinations={primary:{config:state.config,counts:{sent:2},history:[]},secondary:{config:{...state.config,revision:7,channel:'othernews',publishers:[]},counts:{pending:1},history:[]}};
 get('publishing-target').value='secondary';get('publishing-target').events.change();await ctx.loadPublishing();
 assert.equal(get('publishing-channel').value,'@othernews');
 assert.equal(get('publishing-counts').textContent,'pending: 1');
 await get('publishing-form').events.submit({preventDefault(){}});
 const last=JSON.parse(calls.filter(c=>c.options&&JSON.parse(c.options.body).action==='settings').at(-1).options.body);
 assert.equal(last.target,'secondary');assert.equal(last.config.revision,7);assert.equal(last.config.channel,'@othernews');
 state.destinations.secondary.config.channel='-100123456';await ctx.loadPublishing();
 assert.equal(get('publishing-channel').value,'-100123456');
 state.destinations.secondary.history=[{channel:'-100123456',status:'sent',created_at:1}];await ctx.loadPublishing();
 assert.match(get('publishing-history').children[0].textContent,/^-100123456/);
 get('publishing-form').events.input();ctx.window.confirm=()=>false;
 get('publishing-target').value='primary';get('publishing-target').events.change();
 assert.equal(get('publishing-target').value,'secondary');
 console.log('Publishing UI checks passed: server lock, channel-scoped revision saves and queue, literal previews, source validation and unsaved-change guard.');
})().catch(error=>{console.error(error);process.exitCode=1;});

