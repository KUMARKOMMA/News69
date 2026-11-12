/* Exercise signup and token actions without a server, network, storage or real email. */
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
function element(){return {events:{},disabled:false,value:'',checked:false,textContent:'',dataset:{},addEventListener(name,fn){this.events[name]=fn;},focus(){},showModal(){this.open=true;},close(){this.open=false;this.events.close?.();},reset(){this.resets=(this.resets||0)+1;},reportValidity(){return this.valid!==false;}};}
const script=name=>fs.readFileSync(path.join(__dirname,'../../static/js/'+name),'utf8');
(async()=>{
 const ids={};const get=id=>ids[id]||(ids[id]=element());const requests=[];
 const context={document:{getElementById:get},AbortSignal,fetch:async(url,options)=>{requests.push({url,options});return {ok:true,json:async()=>url.endsWith('/form')?{csrf:'fixture-csrf',available:true}:{message:'Check your inbox.'}};}};
 vm.createContext(context);vm.runInContext(script('email_subscription.js'),context);
 await get('email-subscribe-open').events.click();assert.equal(get('email-subscribe-dialog').open,true);
 get('email-address').value=' reader@example.com ';get('email-consent').checked=true;
 await get('email-subscribe-form').events.submit({preventDefault(){}});
 const sent=JSON.parse(requests[1].options.body);assert.equal(sent.email,'reader@example.com');assert.equal(sent.consent,true);
 assert.equal(requests[1].options.headers['X-CSRF-Token'],'fixture-csrf');assert.equal(get('email-subscribe-status').textContent,'Check your inbox.');
 get('email-close').events.click();assert.equal(get('email-subscribe-dialog').open,false);
 for(const action of ['confirm','unsubscribe']){
  const button=element(),status=element(),calls=[],changes=[];
  const ctx={URLSearchParams,AbortSignal,document:{querySelector:()=>({dataset:{action}}),getElementById:id=>id==='email-action-button'?button:status},window:{location:{hash:'#token=opaque-fixture-only',pathname:'/email/'+action},history:{replaceState:(...args)=>changes.push(args)}},fetch:async(url,options)=>{calls.push({url,options});return {ok:true,json:async()=>url.endsWith('/form')?{csrf:'action-csrf'}:{message:'Done'}};}};
  vm.createContext(ctx);vm.runInContext(script('email_action.js'),ctx);
  assert.equal(changes[0][2],'/email/'+action);
  if(action==='confirm'){assert.equal(calls.length,0);await button.events.click();}
  else await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls[1].url,'/api/email/'+action);assert.equal(JSON.parse(calls[1].options.body).token,'opaque-fixture-only');assert.equal(status.textContent,'Done');
 }
 console.log('PASS: signup consent/CSRF, dialog close, deliberate confirmation, immediate unsubscribe and cleared token fragments');
})().catch(error=>{console.error(error);process.exitCode=1;});
