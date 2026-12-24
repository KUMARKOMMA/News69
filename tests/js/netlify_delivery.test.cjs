const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');const vm=require('node:vm');const crypto=require('node:crypto');
(async()=>{
 const webhookWrites=[];let fixtureWebhook=null;
 const rows=new Map();let serial=0,smtpCalls=0,telegramCalls=0,ambiguousEmail=false,ambiguousTelegram=false;
 const backend={
  async getWithMetadata(k){const v=rows.get(k);return v?{data:structuredClone(v.data),etag:v.etag}:null;},
  async setJSON(k,data,options={}){const v=rows.get(k);if(options.onlyIfNew&&v||options.onlyIfMatch&&v?.etag!==options.onlyIfMatch)return {modified:false};const etag=String(++serial);rows.set(k,{data:structuredClone(data),etag});return {modified:true,etag};},
 };
 const env={NEWS69_ADMIN_BRIDGE_SECRET:'fixture-admin-secret-at-least-32-characters',EMAIL_TOKEN_SECRET:'fixture-email-secret-at-least-32-characters',EMAIL_TASK_SECRET:'fixture-email-task-secret-at-least-32',EMAIL_WEBHOOK_SECRET:'fixture-webhook-secret-at-least-32',EMAIL_POSTAL_ADDRESS:'Fixture address',BREVO_API_KEY:'fixture-key',BREVO_SENDER_EMAIL:'owner@example.invalid',EMAIL_OWNER_EMAIL:'owner@example.invalid',EMAIL_DELIVERY_ENABLED:'true',NEWS69_PUBLISH_ENABLED:'true',NEWS69_TELEGRAM_BOT_TOKEN:'fixture-token',NEWS69_RUNTIME_CONTEXT:'deploy-preview',URL:'https://fixture.example'};
 const context=vm.createContext({Buffer,URL,Request,Response,Headers,Date,Intl,console,structuredClone,process:{env},AbortSignal,fetch:async(url,options={})=>{
  if(url==='https://api.brevo.com/v3/webhooks?type=transactional')return Response.json({webhooks:[{id:99,type:'transactional',url:'https://unrelated.invalid/callback'},...(fixtureWebhook?[fixtureWebhook]:[])]});
  if(url==='https://api.brevo.com/v3/webhooks'||url==='https://api.brevo.com/v3/webhooks/42'){const p=JSON.parse(options.body);webhookWrites.push({url,method:options.method,payload:p});fixtureWebhook={...p,id:42};return Response.json({id:42});}
  if(url==='https://api.brevo.com/v3/account')return Response.json({plan:[{type:'free',creditsType:'sendLimit',credits:300}],relay:{enabled:true}});
  if(url==='https://api.brevo.com/v3/senders')return Response.json({senders:[{email:'owner@example.invalid',active:true}]});
  if(url==='https://api.brevo.com/v3/smtp/email'){smtpCalls++;if(ambiguousEmail)throw Error('Fixture timeout');return Response.json({messageId:'fixture-id'});}
  if(String(url).startsWith('https://api.telegram.org/')){telegramCalls++;if(ambiguousTelegram)throw Error('Fixture timeout');return Response.json({ok:true,result:{message_id:100}});}
  throw Error('Unexpected outbound call');
 }});
 const store={writeHistoryDay:async(k,data)=>{const merged=new Map((rows.get(k)?.data||[]).map(x=>[x.key||x.id,x]));for(const x of data)merged.set(x.key||x.id,x);await backend.setJSON(k,[...merged.values()]);},readJSON:async(k,f)=>structuredClone(rows.get(k)?.data??f),writeJSON:async(k,v)=>backend.setJSON(k,v),removeKey:async(k)=>rows.delete(k),jsonResponse:(value,status=200,headers={})=>Response.json(value,{status,headers})};
 let mayHaveWork=true;
 store.mayHavePublishingWork=async()=>mayHaveWork;
 const special={
  '/lib/news.mjs':{getNews:async()=>({items:[],status:'ok'}),getHistory:async()=>({items:[],total:0}),readerSnapshot:data=>data},
  '/lib/summary.mjs':{buildDailySummary:async()=>({}),summaryDay:()=>new Date().toISOString().slice(0,10)},
  '/lib/telegram.mjs':{managedTelegramSnapshot:async()=>({status:'ok',items:[]}),publicTelegram:async()=>({status:'ok',items:Array.from({length:21},(_,i)=>({id:String(i+1),text:'Fixture post'}))}),adminTelegramState:async()=>({}),saveTelegramState:async()=>{}},
 };
 const modules=new Map();
 async function load(file){
  if(modules.has(file))return modules.get(file);
  let m;
  const specific=Object.entries(special).find(([ending])=>file.endsWith(ending))?.[1];
  if(specific||file==='pg'||file==='@netlify/blobs'||file.startsWith('node:')||file.endsWith('/lib/store.mjs')||file.endsWith('/functions/admin.mjs')){
   const values=specific||(file==='pg'?{default:require('pg')}:file==='@netlify/blobs'?{getStore:()=>backend}:file.endsWith('/lib/store.mjs')?store:file.endsWith('/functions/admin.mjs')?{createOwnerSession:async()=>Response.json({ok:true})}:require(file));
   m=new vm.SyntheticModule(Object.keys(values),function(){for(const[k,v]of Object.entries(values))this.setExport(k,v);},{context,identifier:file});
  }else m=new vm.SourceTextModule(fs.readFileSync(file,'utf8'),{context,identifier:file});
  modules.set(file,m);await m.link((name,source)=>load(name.startsWith('.')?path.resolve(path.dirname(source.identifier),name):name));return m;
 }
 async function api(name){const module=await load(path.resolve('netlify/functions/lib/'+name+'.mjs'));await module.evaluate();return module.namespace;}
 const atomic=await api('atomic');await Promise.all(Array.from({length:10},()=>atomic.mutateJSON('counter',{n:0},v=>++v.n)));assert.equal(rows.get('counter').data.n,10,'CAS must not lose concurrent updates');
 const email=await api('email'),pub=await api('publishing');
 const callback=await email.configureEmailWebhook();await email.configureEmailWebhook();assert.equal(callback.url,'https://fixture.example/api/email/webhook');assert.deepEqual(webhookWrites.map(w=>w.method),['POST','PUT']);assert.equal(webhookWrites[1].url,'https://api.brevo.com/v3/webhooks/42');assert.equal(webhookWrites[0].payload.auth.token,env.EMAIL_WEBHOOK_SECRET);assert.ok(!JSON.stringify(callback).includes(env.EMAIL_WEBHOOK_SECRET));assert.equal(smtpCalls,0,'Webhook configuration must not send messages');
 assert.equal(email.emailUnlocked(),false);assert.equal(pub.publishingUnlocked(),false);
 delete env.NEWS69_RUNTIME_CONTEXT;env.CONTEXT='production';env.NEWS69_DELIVERY_CUTOVER_READY='true';assert.equal(email.emailUnlocked(),false);assert.equal(pub.publishingUnlocked(),false,'Build-only context must never unlock Functions');env.NEWS69_DELIVERY_CUTOVER_READY='false';env.NEWS69_RUNTIME_CONTEXT='deploy-preview';
 assert.equal((await email.runEmail()).status,'paused');assert.equal((await pub.runPublishing()).status,'paused');assert.equal(smtpCalls+telegramCalls,0,'Previews must never send');
 const window=email.digestWindow({send_time:'08:00',start_time:'00:00',end_time:'08:00'},'Asia/Kolkata',Date.parse('2026-11-11T03:00:00Z'));
 assert.equal(new Date(window.start).toISOString(),'2026-11-10T18:30:00.000Z');assert.equal(new Date(window.end).toISOString(),'2026-11-11T02:30:00.000Z');
 const expected=crypto.createHmac('sha256',env.EMAIL_TOKEN_SECRET).update('unsubscribe.fixture.').digest('hex');assert.equal(email.opaqueToken(env.EMAIL_TOKEN_SECRET,'unsubscribe','fixture'),'fixture..'+expected,'Legacy unsubscribe tokens must remain compatible');
 env.NEWS69_RUNTIME_CONTEXT='production';env.NEWS69_DELIVERY_CUTOVER_READY='true';
 const base='https://fixture.example';
 const formResponse=await email.emailPublic(new Request(base+'/api/email/form'),'email/form',{});const form=await formResponse.json(),cookie=formResponse.headers.get('set-cookie').split(';')[0];
 const request=(route,data,headers={})=>new Request(base+'/api/'+route,{method:'POST',headers:{Origin:base,Cookie:cookie,'X-CSRF-Token':form.csrf,'Content-Type':'application/json',...headers},body:JSON.stringify(data)});
 await assert.rejects(email.emailPublic(request('email/subscribe',{consent:true,email:'reader@example.invalid'},{Origin:'https://other.invalid'}),'email/subscribe',{ip:'fixture'}),e=>e.status===403);
 await email.emailPublic(request('email/subscribe',{consent:true,email:'reader@example.invalid'}),'email/subscribe',{ip:'fixture'});
 let state=rows.get('email:state').data;assert.equal(state.subscribers[0].status,'pending');assert.equal(state.jobs.length,1);
 const sub=state.subscribers[0],confirmation=email.opaqueToken(env.EMAIL_TOKEN_SECRET,'confirm',sub.generation,Math.floor(Date.parse(sub.confirmation_expires)/1000));
 const confirmed=await email.emailPublic(request('email/confirm',{token:confirmation}),'email/confirm',{});assert.equal((await confirmed.json()).ok,true);
 // Confirming before the queued confirmation send must cancel it rather than send stale mail.
 await email.runEmail();assert.equal(smtpCalls,0);
 const id=state.subscribers[0].id;
 await atomic.mutateJSON('email:state',{},s=>{s.jobs.push({id:'fixture-digest',kind:'digest',slot_id:'evening',subscriber_id:id,generation:sub.generation,recipient:sub.email,edition_id:'fixture',status:'pending',attempts:0,created_at:new Date().toISOString(),expires_at:new Date(Date.now()+3600000).toISOString()});s.settings.enabled=true;s.settings.slots[1].enabled=true;});
 const now=new Date().toISOString();await store.writeJSON('email:edition:fixture',{name:'News 69',slot_id:'evening',timezone:'Asia/Kolkata',window_start:now,window_end:now,items:[{headline:'Fixture headline',source:'Fixture publisher',published_at:now,url:'https://example.invalid/story'}],notice:'Not investment advice.'});
 await Promise.all([email.runEmail(),email.runEmail()]);assert.equal(smtpCalls,1,'Concurrent workers must not duplicate mail');await email.runEmail();assert.equal(smtpCalls,1);
 const webhook=event=>email.emailPublic(new Request(base+'/api/email/webhook',{method:'POST',headers:{Authorization:'Bearer '+env.EMAIL_WEBHOOK_SECRET,'Content-Type':'application/json'},body:JSON.stringify(event)}),'email/webhook',{});
 await webhook({event:'hard_bounce',email:sub.email,'message-id':'unrelated-application'});assert.equal(rows.get('email:state').data.subscribers[0].status,'confirmed','Unrelated provider applications must not suppress subscribers');
 await webhook({event:'delivered',email:sub.email,'message-id':'fixture-id'});assert.equal(rows.get('email:state').data.jobs.find(j=>j.id==='fixture-digest').status,'delivered');
 const unsubscribe=email.opaqueToken(env.EMAIL_TOKEN_SECRET,'unsubscribe',sub.generation);await email.emailPublic(request('email/unsubscribe',{token:unsubscribe}),'email/unsubscribe',{});assert.equal(rows.get('email:state').data.subscribers[0].status,'unsubscribed');
 await atomic.mutateJSON('email:state',{},s=>{s.subscribers[0].status='complaint';});await email.emailPublic(request('email/unsubscribe',{token:unsubscribe}),'email/unsubscribe',{});assert.equal(rows.get('email:state').data.subscribers[0].status,'complaint','Unsubscribe must not erase complaint suppression');
 // Ambiguous provider responses must never be retried as fresh messages.
 await atomic.mutateJSON('email:state',{},s=>{s.jobs.push({id:'ambiguous',kind:'test',recipient:'owner@example.invalid',edition_id:'fixture',status:'pending',attempts:0,created_at:now,expires_at:new Date(Date.now()+3600000).toISOString()});});
 ambiguousEmail=true;await email.runEmail();const calls=smtpCalls;await email.runEmail();assert.equal(smtpCalls,calls);assert.equal(rows.get('email:state').data.jobs.find(j=>j.id==='ambiguous').status,'uncertain');
 await store.writeJSON('publishing:state',{primary:{config:{revision:0,enabled:true,channel:'news69k',chat_id:-123,interval_minutes:0,format:'individual',publishers:[],region:'All',include_brief:true},jobs:[],seen:{},baseline:true,next_send_at:0,audit:[]},secondary:{config:{enabled:false},jobs:[],seen:{},baseline:true,audit:[]}});
 const old={headline:'Old fixture story',url:'https://example.invalid/old',source:'Fixture',source_id:'fixture',region:'India'};const newer={...old,headline:'New fixture story',url:'https://example.invalid/new'};
 await pub.enqueuePublishing([old]);assert.equal(rows.get('publishing:state').data.primary.jobs.length,0,'First baseline must not replay old stories');
 await pub.enqueuePublishing([{...newer,archive_only:true},{...newer,stale:true}]);
 assert.equal(rows.get('publishing:state').data.primary.jobs.length,0,'Cached or historical listings must stay out of the queue');
 mayHaveWork=false;
 const writesBeforeIdle=serial;
 assert.equal((await pub.runPublishing()).processed,0);
 assert.equal(serial,writesBeforeIdle,'No lease writes on an idle timer');
 mayHaveWork=true;
 await pub.enqueuePublishing([old,newer]);await pub.enqueuePublishing([old,newer]);assert.equal(rows.get('publishing:state').data.primary.jobs.length,1);
 await Promise.all([pub.runPublishing(),pub.runPublishing()]);assert.equal(telegramCalls,1,'Concurrent workers must not duplicate Telegram posts');
 await atomic.mutateJSON('publishing:state',{},s=>{s.primary.next_send_at=0;s.primary.jobs.push({...s.primary.jobs[0],id:'ambiguous-post',status:'pending',attempts:0});});ambiguousTelegram=true;await pub.runPublishing();const telegramCount=telegramCalls;await pub.runPublishing();assert.equal(telegramCalls,telegramCount);assert.equal(rows.get('publishing:state').data.primary.jobs.at(-1).status,'uncertain');
 assert.throws(()=>pub.destination('12345'));assert.equal(pub.destination('@News69k'),'news69k');
 env.NEWS69_DELIVERY_CUTOVER_READY='false';const migration=await api('migration');
 const bundle={format:'news69-migration-v2',history:[{headline:'Archived fixture',url:'https://example.invalid/archive',source_id:'fixture',source:'Fixture',collected_at:now}],email:{settings:JSON.parse(JSON.stringify(email.DEFAULT_EMAIL)),subscribers:[{id:'legacy',email:'legacy@example.invalid',generation:'legacygen',status:'unsubscribed',consent_at:now,consent_version:'news69-daily-v1'}],tokens:[{hash:'a'.repeat(64),subscriber_id:'legacy',generation:'legacygen'}],messages:[]},telegram:{feed:{items:[{id:'1',text:'Fixture copy',expires_at:null}]},moderation:{rules:{},pending:[]},source:{channel:'news69k'}},publishing:{config:{enabled:false}}};
 const imported=await migration.importMigration(bundle);assert.equal(imported.subscribers,1);assert.equal(rows.get('email:state').data.subscribers[0].status,'unsubscribed');assert.equal(rows.get('telegram:state').data.feed.items[0].expires_at,null,'Cancelled expiry must survive import');assert.equal(rows.get('history:'+now.slice(0,10)).data[0].collected_at,now);
 assert.equal((await migration.importMigration(bundle)).ok,true,'Same export retry must be idempotent');await assert.rejects(migration.importMigration({...bundle,exported_at:'different'}),e=>e.status===409);
 env.POCH_NEWS69_SECRET='fixture-poch-secret-at-least-32-characters';env.POCH_NEWS69_OWNER_ID='123456';
 const poch=await load(path.resolve('netlify/functions/poch-login.mjs'));await poch.evaluate();
 const issue=()=>poch.namespace.default(new Request(base+'/admin/poch/tickets',{method:'POST',headers:{Authorization:'Bearer '+env.POCH_NEWS69_SECRET,'Content-Type':'application/json'},body:JSON.stringify({owner:env.POCH_NEWS69_OWNER_ID})}));
 const issued=await issue();assert.equal(issued.status,200);const ticket=(await issued.json()).ticket;
 const consume=origin=>poch.namespace.default(new Request(base+'/admin/poch/session',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({ticket})}));
 assert.equal((await consume('https://other.invalid')).status,403);
 const outcomes=await Promise.all([consume(base),consume(base)]);assert.deepEqual(outcomes.map(x=>x.status).sort(),[200,401],'A one-use ticket must not create two sessions');
 const publicApi=await load(path.resolve('netlify/functions/api.mjs'));await publicApi.evaluate();
 await store.writeJSON('market:quotes',{status:'ok',updated_at:new Date().toISOString(),quotes:[{id:'fixture',price:1}]});
 const firstQuote=await publicApi.namespace.default(new Request(base+'/api/quotes'));assert.equal(firstQuote.status,200);const etag=firstQuote.headers.get('etag');assert.ok(etag);
 assert.equal((await publicApi.namespace.default(new Request(base+'/api/quotes',{headers:{'If-None-Match':etag}}))).status,304,'Unchanged payload must avoid retransmission');
 assert.equal((await publicApi.namespace.default(new Request(base+'/api/quotes?scope=other',{headers:{'If-None-Match':etag}}))).status,200,'Validators must remain scoped to the exact URL');
 const lastPage=await publicApi.namespace.default(new Request(base+'/api/telegram?page=99'));const last=await lastPage.json();assert.equal(last.page,3);assert.equal(last.items.length,1);
 assert.equal((await (await publicApi.namespace.default(new Request(base+'/api/telegram'))).json()).items.length,21,'Legacy unpaged Telegram callers retain all copies');
 assert.equal((await publicApi.namespace.default(new Request(base+'/api/telegram?page=1.5'))).status,400);
 const reader=await api('legacy-database'),queries=[];
 assert.equal(reader.legacyTLS('').rejectUnauthorized,true);const caFixture=require('node:tls').rootCertificates[0];const strictTLS=reader.legacyTLS(caFixture);assert.equal(strictTLS.ca,caFixture.trim());assert.equal(strictTLS.rejectUnauthorized,true);assert.equal(strictTLS.checkServerIdentity,undefined,'Keep Node hostname verification intact');assert.throws(()=>reader.legacyTLS('not a certificate'));assert.throws(()=>reader.legacyTLS('x'.repeat(32769)));
 const fakeClient={async query(sql,params=[]){queries.push({sql,params});if(sql.includes('information_schema.tables'))return {rows:['market_cache','news69_news_history','news69_email_subscribers','users'].map(table_name=>({table_name}))};if(sql.includes('FROM public.market_cache'))return {rows:[{key:'news69:control:v1',payload:JSON.stringify({sources:[],settings:{},policies:{}})}]};if(sql.includes('FROM public.news69_email_subscribers'))return {rows:[{id:'existing',email:'saved@example.invalid',generation:'savedgen',status:'unsubscribed',consent_at:now,consent_version:'news69-daily-v1'}]};return {rows:[]};}};
 const sourceBundle=await reader.readLegacyRows(fakeClient);assert.equal(sourceBundle.email.subscribers[0].status,'unsubscribed');assert.equal(sourceBundle.telegram.moderation.rules.photo,true);
 assert.match(queries[0].sql,/READ ONLY/);assert.equal(queries.at(-1).sql,'COMMIT');assert.ok(!queries.some(q=>/^(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)/i.test(q.sql)));assert.ok(!queries.some(q=>q.sql.includes('FROM public.users')),'Migration must not read unrelated user records');
 console.log('Delivery migration checks passed: atomic concurrency, preview locks, IST windows, legacy tokens, consent, CSRF, suppression, email/Telegram deduplication, ambiguous-send safety and idempotent import');
})().catch(e=>{console.error(e);process.exitCode=1;});
