import {createHash} from 'node:crypto';
import {triggerBackground} from "./background.mjs";
import {readJSON,writeJSON} from './store.mjs';
import {getStore} from '@netlify/blobs';
import {lease,mutateJSON} from './atomic.mjs';
import {DEFAULT_SETTINGS,defaultAdminState} from './feeds.mjs';
import {emptyEmail,emailAddress,DEFAULT_EMAIL} from './email.mjs';
const hash=s=>createHash('sha256').update(s).digest('hex');
const fail=message=>{throw new Error(message);};
function object(v){return v&&typeof v==='object'&&!Array.isArray(v);}
export async function migrationStatus(){return {complete:await readJSON('migration:legacy-import-complete',null),attempt:await readJSON('migration:attempt',null),cutover_ready:process.env.NEWS69_DELIVERY_CUTOVER_READY==='true',database_configured:Boolean(process.env.NEWS69_LEGACY_DATABASE_URL),note:'Import a private News69 migration export. Existing subscriber consent and suppression states are preserved. Delivery stays paused until cutover is enabled.'};}
export async function importMigration(body){
 if(!object(body)||body.format!=='news69-migration-v2'||!Array.isArray(body.history)||!object(body.email)||!Array.isArray(body.email.subscribers)||!Array.isArray(body.email.tokens)||!Array.isArray(body.email.messages))fail('Supply a complete News69 migration v2 export');
 if(process.env.NEWS69_DELIVERY_CUTOVER_READY==='true')fail('Pause delivery before importing legacy data');
 if(body.history.length>30000||body.email.subscribers.length>5000||body.email.messages.length>60000)fail('Migration package exceeds supported limits');
 const id=hash(JSON.stringify(body)),done=await readJSON('migration:legacy-import-complete',null);if(done){if(done.package_id===id)return {ok:true,...done};throw Object.assign(new Error('An import was already completed. Restore or reconcile it before replacing data.'),{status:409});}
 const site=body.site_state||defaultAdminState();if(!Array.isArray(site.sources)||site.sources.length>40||!object(site.settings)||!object(site.policies||{}))fail('Invalid source/settings export');
 for(const s of site.sources)if(!/^[a-z][a-z0-9_-]{0,39}$/.test(s.id||'')||typeof s.name!=='string'||typeof s.url!=='string'||!s.url.startsWith('https://'))fail('Invalid saved RSS source');
 const telegram=body.telegram;if(!object(telegram)||!object(telegram.feed)||!Array.isArray(telegram.feed.items)||!object(telegram.moderation)||!object(telegram.source))fail('Invalid Telegram export');
 const email=emptyEmail();email.settings={...DEFAULT_EMAIL,...body.email.settings};
 if(!Array.isArray(body.email.settings?.slots)){email.settings.slots=structuredClone(DEFAULT_EMAIL.slots);email.settings.slots[1]={...email.settings.slots[1],enabled:Boolean(body.email.settings?.enabled),send_time:body.email.settings?.send_time||'20:00',end_time:body.email.settings?.send_time||'20:00'};}
 const ids=new Set(),addresses=new Set();
 for(const row of body.email.subscribers){if(!object(row)||!row.id||!row.generation||!['pending','confirmed','unsubscribed','bounced','complaint'].includes(row.status)||!row.consent_at||!row.consent_version)fail('Invalid subscriber consent record');const address=emailAddress(row.email);if(ids.has(row.id)||addresses.has(address))fail('Duplicate subscriber records');ids.add(row.id);addresses.add(address);email.subscribers.push({...row,email:address});}
 for(const token of body.email.tokens){if(!/^[a-f0-9]{64}$/.test(token.hash||'')||!ids.has(token.subscriber_id)||!token.generation)fail('Invalid unsubscribe token record');email.tokens[token.hash]={subscriber_id:token.subscriber_id,generation:token.generation};}
 email.attempts=(body.email.attempts||[]).map(x=>({actor:x.actor_hash||x.actor,at:typeof x.at==='number'?x.at:Date.parse(x.at)})).filter(x=>x.actor&&x.at>Date.now()-3600000);
 email.events=(body.email.events||[]).map(x=>x.id).slice(-3000);
 const editionManifest = process.env.NEWS69_RUNTIME_CONTEXT === 'preview' && body.preview_edition_export_id
  ? await readJSON('migration:prepared-editions:'+body.preview_edition_export_id,null) : null;
 if(body.preview_edition_export_id && (!editionManifest || editionManifest.package_id!==id || editionManifest.count!==body.email.messages.length))
  fail('Prepared preview email editions could not be verified');
 const editions=[];
 for(const row of body.email.messages){if(!object(row)||!row.id||!['confirmation','digest','test'].includes(row.kind))fail('Invalid delivery record');const payload=typeof row.payload==='string'?JSON.parse(row.payload):row.payload||{};const editionId='legacy-'+row.id;if(!editionManifest)editions.push([editionId,payload]);
  const {payload: _editionPayload, ...job}=row;
  const status=['queued','retry','claimed'].includes(row.status)?'pending':['sending','submitting'].includes(row.status)?'uncertain':row.status;
  email.jobs.push({...job,recipient:emailAddress(row.recipient),status,slot_id:payload.slot_id||'evening',edition_id:editionId,attempts:Number(row.attempts)||0,error:status==='uncertain'?'Delivery interrupted before migration; not automatically resent':row.error});
 }
 for(const q of body.email.quota||[]){const at=Date.parse(q.reserved_at);if(at>Date.now()-86400000)email.quota.push({id:q.message_id||q.id,at});}
 for(const e of body.email.editions||[])if(e.day)email.editions[e.day+':'+(e.slot_id||'evening')]=Date.parse(e.cutoff)||Date.now();
 // Preserve long delivery history separately; only active/recent jobs occupy the working queue.
 const archiveJobs=email.jobs.filter(j=>!['pending','sending','claimed'].includes(j.status));email.jobs=[...email.jobs.filter(j=>['pending','sending','claimed'].includes(j.status)),...email.jobs.filter(j=>!['pending','sending','claimed'].includes(j.status)).slice(-2500)];
 const publishing={};const legacy=body.publishing||{};
 for(const key of ['primary','secondary']){const v=key==='primary'?(legacy.primary||legacy):legacy.secondary||{};const cfg={revision:0,enabled:false,channel:key==='primary'?'news69k':'',chat_id:null,interval_minutes:0,format:'individual',publishers:[],region:'All',include_brief:true,...v.config};
  publishing[key]={config:cfg,seen:Object.fromEntries(Object.entries(v.seen||{}).map(([k,t])=>[k,Number(t)<1e12?Number(t)*1000:Number(t)])),baseline:v.baseline??true,next_send_at:Number(v.next_send_at||0)*1000,audit:v.audit||[],jobs:(v.jobs||[]).map(j=>({...j,created_at:j.created_at*1000,due_at:(j.due_at||0)*1000,claimed_at:(j.claimed_at||0)*1000,status:j.status==='sending'?'uncertain':j.status,error:j.status==='sending'?'Interrupted before migration; not automatically resent':j.error}))};
 }
 const groups=new Map();for(const row of body.history){if(!object(row)||!row.url||!row.headline||!row.collected_at)fail('Invalid archived story');const stamp=Date.parse(row.collected_at);if(!Number.isFinite(stamp))fail('Invalid archive timestamp');if(stamp<Date.now()-8*86400000)continue;const day=new Date(stamp).toISOString().slice(0,10);if(!groups.has(day))groups.set(day,[]);groups.get(day).push({...row,id:row.id||hash(row.url).slice(0,20),key:row.key||hash(row.source_id+'\0'+row.url)});}
 const writes=[['admin:state',{...site,settings:{...DEFAULT_SETTINGS,...site.settings}}],['telegram:state',telegram],['email:state',email],['publishing:state',publishing]];
 for(const [,value]of writes)if(Buffer.byteLength(JSON.stringify(value))>4_800_000)fail('A migration record exceeds the 4.8 MB storage limit; split the export before importing');
 const release=await lease('migration:lock',300);if(!release)throw Object.assign(new Error('Migration is already running'),{status:409});
 try{
  await writeJSON('migration:attempt',{package_id:id,status:'running',started_at:new Date().toISOString()});
  for(const [key,value]of writes){const backupKey='migration:backup:'+id+':'+key;await mutateJSON(backupKey,{saved:false},b=>{if(!b.saved){b.saved=true;b.value=null;}});const saved=await readJSON(key,null);await mutateJSON(backupKey,{saved:false},b=>{if(!b.captured){b.captured=true;b.value=saved;}});await writeJSON(key,value);}
  for(let i=0;i<editions.length;i+=12)await Promise.all(editions.slice(i,i+12).map(([editionId,value])=>writeJSON('email:edition:'+editionId,value)));
  for(let i=0;i<(body.email.events||[]).length;i+=300)await writeJSON('email:legacy-events:'+id+':'+i,body.email.events.slice(i,i+300));
  for(let i=0;i<archiveJobs.length;i+=300)await writeJSON('email:legacy-deliveries:'+id+':'+i,archiveJobs.slice(i,i+300));
  for(const [day,rows]of groups)await mutateJSON('history:'+day,[],existing=>{const merged=new Map(existing.map(x=>[x.key||x.id,x]));for(const row of rows)merged.set(row.key,row);existing.splice(0,existing.length,...merged.values());});
  const result={package_id:id,imported_at:new Date().toISOString(),site_settings:true,telegram_state:true,history_items:body.history.length,subscribers:email.subscribers.length,delivery_records:body.email.messages.length,webhook_events:(body.email.events||[]).length,publishing_destinations:2,source_exported_at:body.exported_at||null};
  await writeJSON('migration:legacy-import-complete',result);await writeJSON('migration:attempt',{...result,status:'completed'});return {ok:true,...result};
 }catch(e){await writeJSON('migration:attempt',{package_id:id,status:'failed',error:'Import incomplete; delivery remains paused. Retry the same export.',at:new Date().toISOString()});throw e;}finally{await release();}
}
export async function pullLegacy(){
 const base=process.env.NEWS69_ADMIN_BRIDGE_URL||'https://telegram-bot-multi-user.onrender.com';
 const paths=['state','telegram','publishing'];const status={};
 await Promise.all(paths.map(async path=>{try{const response=await fetch(new URL('/bridge/news69/'+path,base),{headers:{Authorization:'Bearer '+process.env.NEWS69_ADMIN_BRIDGE_SECRET},signal:AbortSignal.timeout(8000)});const value=response.ok?await response.json().catch(()=>null):null;status[path]=value&&typeof value==='object'?'reachable':'unavailable';}catch{status[path]='unavailable';}}));
 return {ok:Object.values(status).every(x=>x==='reachable'),sources:status,note:'A complete private database export is required to preserve subscriber consent, suppression records, publishing queues and history. No data was replaced.'};
}

export async function queueMigration(request,body) {
 if(!object(body)||body.format!=="news69-migration-v2")fail("Choose a complete News69 migration v2 export");
 const id=hash(JSON.stringify(body)),done=await readJSON("migration:legacy-import-complete",null);
 if(done){if(done.package_id===id)return {ok:true,...done};throw Object.assign(new Error("A data import was already completed"),{status:409});}
 const serialized=JSON.stringify(body),chunkSize=900_000,parts=Math.ceil(serialized.length/chunkSize);
 for(let index=0;index<parts;index++)await writeJSON("migration:package:"+id+":part:"+index,serialized.slice(index*chunkSize,(index+1)*chunkSize));
 await writeJSON("migration:package:"+id,{chunked:true,parts});
 await writeJSON("migration:attempt",{package_id:id,status:"queued",at:new Date().toISOString()});
 const queued=await triggerBackground(request,[{type:"migration",id}]);
 if(!queued)throw Object.assign(new Error("Migration could not be queued. Retry shortly."),{status:503});
 return {accepted:true,status:"queued",package_id:id};
}

export async function queueLegacyDatabase(request) {
 const done=await readJSON("migration:legacy-import-complete",null);if(done)return {ok:true,...done};
 if(!process.env.NEWS69_LEGACY_DATABASE_URL)throw Object.assign(new Error("Temporary legacy database connection is not configured"),{status:503});
 if(process.env.NEWS69_DELIVERY_CUTOVER_READY==="true")throw new Error("Pause delivery before migrating data");
 const queued=await triggerBackground(request,[{type:"legacy-database",id:"news69"}]);
 if(!queued)throw Object.assign(new Error("Migration could not be queued. Retry shortly."),{status:503});
 await writeJSON("migration:attempt",{status:"queued",source:"legacy-database",at:new Date().toISOString()});
 return {accepted:true,status:"queued"};
}

export async function exportMigration(partNumber = null, sessionExportId = null) {
 const store=getStore({name:'news69-primary',consistency:'strong'});
 const readOptional=async(key,fallback)=>await store.get(key,{type:'json'})??fallback;
 const sessionManifestKey='migration:export:session:manifest';
 const sessionPartKey=number=>'migration:export:session:part:'+number;
 if(partNumber!==null){
  const session=await readOptional(sessionManifestKey,null);
  if(!/^[a-f0-9]{64}$/.test(sessionExportId||'')||!session||session.export_id!==sessionExportId||session.expires_at<Date.now())throw Object.assign(new Error('This export session expired or changed. Download a fresh sectional export.'),{status:409});
  const saved=await readOptional(sessionPartKey(partNumber),null);
  if(!saved||saved.part!==partNumber||saved.total_parts!==session.total_parts||saved.export_id!==sessionExportId)throw Object.assign(new Error('This export part is unavailable. Start a fresh sectional export.'),{status:404});
  if(partNumber===session.total_parts){
   await store.delete(sessionManifestKey);
   for(let index=1;index<=session.total_parts;index++)await store.delete(sessionPartKey(index));
  }
  return saved;
 }
 const previous=await readOptional(sessionManifestKey,null);
 if(previous&&Number.isInteger(previous.total_parts)){
  await store.delete(sessionManifestKey);
  for(let index=1;index<=previous.total_parts;index++)await store.delete(sessionPartKey(index));
 }
 const email=await readOptional('email:state',emptyEmail());
 const site=await readOptional('admin:state',defaultAdminState());
 const telegram=await readOptional('telegram:state',{feed:{items:[]},moderation:{},source:{}});
 const history=[];
 let cursor;
 do {
  const page=await store.list({prefix:'history:',cursor,limit:1000});
  for(const blob of page.blobs||[]){
   const day=blob.key.slice('history:'.length);
   if(!/^\\d{4}-\\d{2}-\\d{2}$/.test(day)||Date.parse(day+'T00:00:00Z')<Date.now()-8*86400000)continue;
   const rows=await store.get(blob.key,{type:'json'});
   if(Array.isArray(rows))history.push(...rows);
  }
  cursor=page.cursor;
 } while(cursor);
 const messages=[];
 for(const job of email.jobs||[]){
  let payload={};
  if(job.edition_id)payload=await readOptional('email:edition:'+job.edition_id,{});
  messages.push({...job,payload});
 }
 const events=(email.events||[]).map(id=>({id}));
 const publishingState=await readOptional('publishing:state',{});
 const publishing={};
 for(const name of ['primary','secondary']){
  const value=publishingState[name]||{};
  publishing[name]={config:value.config||{},seen:Object.fromEntries(Object.entries(value.seen||{}).map(([key,time])=>[key,Math.floor(Number(time)/1000)])),baseline:value.baseline,next_send_at:Math.floor(Number(value.next_send_at||0)/1000),audit:value.audit||[],jobs:(value.jobs||[]).map(job=>({...job,created_at:Math.floor(Number(job.created_at||0)/1000),due_at:Math.floor(Number(job.due_at||0)/1000),claimed_at:Math.floor(Number(job.claimed_at||0)/1000)}))};
 }
 const output={format:'news69-migration-v2',exported_at:new Date().toISOString(),site_state:site,telegram,history,email:{settings:email.settings||{},subscribers:email.subscribers||[],tokens:Object.entries(email.tokens||{}).map(([hash,value])=>({hash,...value})),attempts:email.attempts||[],events,messages,quota:(email.quota||[]).map(item=>({message_id:item.id,reserved_at:new Date(item.at).toISOString()})),editions:Object.entries(email.editions||{}).map(([key,cutoff])=>{const [day,slot_id]=key.split(':');return {day,slot_id,cutoff:new Date(cutoff).toISOString()}})},publishing};

 const exportId=hash(JSON.stringify({...output,exported_at:null}));
 const core={site_state:output.site_state,telegram:output.telegram,email:{settings:output.email.settings},publishing:output.publishing};
 const sections=[
  ['history',output.history],
  ['email.subscribers',output.email.subscribers],
  ['email.tokens',output.email.tokens],
  ['email.attempts',output.email.attempts],
  ['email.events',output.email.events],
  ['email.messages',output.email.messages],
  ['email.quota',output.email.quota],
  ['email.editions',output.email.editions],
 ];
 const groups=[];
 for(const [name,items] of sections){
  for(let start=0;start<items.length;){
   let end=start+100;
   while(end>start+1&&Buffer.byteLength(JSON.stringify({name,items:items.slice(start,end)}))>2_500_000)end=Math.max(start+1,start+Math.floor((end-start)/2));
   const batch=items.slice(start,end);
   if(Buffer.byteLength(JSON.stringify({name,items:batch}))>2_500_000)throw Object.assign(new Error('A single saved record is too large to export safely.'),{status:413});
   groups.push({name,items:batch});start=end;
  }
 }
 const maxPartBytes=2_800_000;
 const packed=[[]];
 const partSize=(collections,index)=>Buffer.byteLength(JSON.stringify({
  format:'news69-migration-part-v1',export_id:exportId,part:index+1,total_parts:1000,
  ...(index===0?{exported_at:output.exported_at,core}:{}),collections,
 }));
 if(partSize([],0)>maxPartBytes)throw Object.assign(new Error('Saved site, Telegram and publishing settings exceed the safe export section size.'),{status:413});
 for(const group of groups){
  const index=packed.length-1,candidate=packed[index].concat(group);
  if(partSize(candidate,index)<=maxPartBytes){packed[index]=candidate;continue;}
  if(packed[index].length)packed.push([group]);
  else if(index===0)packed.push([group]);
  else throw Object.assign(new Error('A saved export section exceeds the safe upload size.'),{status:413});
  if(partSize(packed[packed.length-1],packed.length-1)>maxPartBytes)throw Object.assign(new Error('A saved export section exceeds the safe upload size.'),{status:413});
 }
 const result=packed.map((collections,index)=>({
  format:'news69-migration-part-v1',export_id:exportId,part:index+1,total_parts:packed.length,
  ...(index===0?{exported_at:output.exported_at,core}:{}),collections,
 }));
 const manifest={format:'news69-migration-manifest-v1',export_id:exportId,total_parts:result.length,counts:{history:output.history.length,subscribers:output.email.subscribers.length,messages:output.email.messages.length}};
 for(const part of result)await store.setJSON(sessionPartKey(part.part),part);
 await store.setJSON(sessionManifestKey,{...manifest,expires_at:Date.now()+15*60_000});
 return manifest;
}

export async function stageMigrationPart(part) {
 if(!object(part)||part.format!=='news69-migration-part-v1'||!/^[a-f0-9]{64}$/.test(part.export_id||'')||!Number.isInteger(part.part)||!Number.isInteger(part.total_parts)||part.total_parts<1||part.total_parts>1000||part.part<1||part.part>part.total_parts||!Array.isArray(part.collections))fail('Invalid News69 migration part');
 if(Buffer.byteLength(JSON.stringify(part))>3_000_000)throw Object.assign(new Error('Migration part exceeds the safe upload limit.'),{status:413});
 await writeJSON('migration:upload:'+part.export_id+':'+part.part,part);
 await writeJSON('migration:upload-manifest:'+part.export_id,{total_parts:part.total_parts,updated_at:new Date().toISOString()});
 return {ok:true,part:part.part,total_parts:part.total_parts};
}
export async function queueStagedMigration(exportId,request) {
 if(!/^[a-f0-9]{64}$/.test(exportId||''))fail('Invalid export identifier');
 const manifest=await readJSON('migration:upload-manifest:'+exportId,null);
 if(!manifest||!Number.isInteger(manifest.total_parts))fail('Upload the migration parts first');
 const body={format:'news69-migration-v2',exported_at:null,history:[],site_state:null,telegram:null,email:{settings:{},subscribers:[],tokens:[],attempts:[],events:[],messages:[],quota:[],editions:[]},publishing:{}};
 for(let part=1;part<=manifest.total_parts;part++){
  const data=await readJSON('migration:upload:'+exportId+':'+part,null);
  if(!data||data.part!==part||data.total_parts!==manifest.total_parts)fail('Migration part '+part+' is missing. Upload every part and retry.');
  if(part===1){body.exported_at=data.exported_at;body.site_state=data.core?.site_state;body.telegram=data.core?.telegram;body.email.settings=data.core?.email?.settings||{};body.publishing=data.core?.publishing||{};}
  for(const collection of data.collections){
   const target=collection.name==='history'?body.history:collection.name.startsWith('email.')?body.email[collection.name.slice(6)]:null;
   if(!Array.isArray(target)||!Array.isArray(collection.items))fail('Invalid migration section '+collection.name);
   target.push(...collection.items);
  }
 }
 if(!body.site_state||!body.telegram)fail('The first migration part is incomplete');
 const queued=await queueMigration(request,body);
 for(let part=1;part<=manifest.total_parts;part++)await writeJSON('migration:upload:'+exportId+':'+part,{deleted:true});
 await writeJSON('migration:upload-manifest:'+exportId,{deleted:true});
 return queued;
}
