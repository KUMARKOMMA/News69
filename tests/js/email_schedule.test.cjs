/* Owner schedule controls submit both independent switches/ranges without sending email. */
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const nodes={};
function node(){return {events:{},checked:false,value:'',disabled:false,textContent:'',hidden:false,classList:{toggle(){}},replaceChildren(){},append(){},addEventListener(k,f){this.events[k]=f;}};}
const get=id=>nodes[id]||(nodes[id]=node());
const state={settings:{revision:4,enabled:true,timezone:'Asia/Kolkata',slots:[{id:'morning',enabled:false,send_time:'08:00',start_time:'20:00',end_time:'08:00'},{id:'evening',enabled:true,send_time:'20:00',start_time:'08:00',end_time:'20:00'}]},subscribers:3,confirmed:2,deliveries:[],allowance:{reserved_24h:2},setup:{remaining:298,missing:[],live_enabled:false,provider_verified:false,owner_verified:false}};
const calls=[];
let discard=false;
const context={document:{getElementById:get,createElement:node},currentScreen:'email',confirmDiscard:()=>discard,changed(){context.dirty=true;},formatTime:v=>v,dirty:true,api:async(p,o)=>{calls.push({p,o});if(p==='email/check')return {state,note:'Verified'};return state;},setTimeout(){},crypto:{randomUUID:()=> 'fixture'},window:{confirm:()=>{throw Error('No test email allowed')}}};
vm.createContext(context);vm.runInContext(fs.readFileSync(path.join(__dirname,'../../static/js/email_admin.js'),'utf8'),context);
(async()=>{
 await context.loadEmailDigest();
 assert.equal(get('email-morning-enabled').checked,false);assert.equal(get('email-evening-enabled').checked,true);
 assert.equal(get('email-delivery-delay').value,20);
 assert.equal(get('email-save-settings').disabled,false);
 get('email-delivery-delay').value=35;
 get('email-settings-form').events.input();
 get('email-owner-reload').events.click();
 assert.equal(calls.filter(c=>c.p==='email').length,1);
 await get('email-check-provider').events.click();
 assert.equal(get('email-delivery-delay').value,35);
 assert.equal(context.dirty,true);
 get('email-delivery-delay').valueAsNumber=35;
 assert.equal(get('email-morning-start').value,'20:00');assert.equal(get('email-owner-test').disabled,true);
 get('email-morning-enabled').checked=true;get('email-evening-enabled').checked=false;
 await get('email-settings-form').events.submit({preventDefault(){}});
 const sent=JSON.parse(calls.find(c=>c.p==='email/settings').o.body);
 assert.equal(sent.slots[0].enabled,true);assert.equal(sent.slots[1].enabled,false);assert.equal(sent.slots[0].start_time,'20:00');
 assert.equal(sent.delivery_delay_minutes,35);
 assert.equal(calls.filter(c=>c.p==='email').length,1);
 assert.equal(context.dirty,false);
 assert.equal(sent.revision,4);assert.equal(sent.timezone,'Asia/Kolkata');
 get('email-preview-kind').value='digest';get('email-preview-slot').value='morning';get('email-preview-load').events.click();
 assert.ok(get('email-preview-frame').src.endsWith('kind=digest&slot=morning'));
 assert.ok(!calls.some(c=>c.p==='email/test'));
 console.log('PASS: independent switches, ranges, revision, selected preview and live-send lock');
})().catch(e=>{console.error(e);process.exitCode=1});
