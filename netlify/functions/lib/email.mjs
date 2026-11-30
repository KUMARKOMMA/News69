import {createHash,createHmac,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {mutateJSON,lease} from './atomic.mjs';
import {readJSON,writeJSON,removeKey,jsonResponse} from './store.mjs';
const KEY='email:state';
const DAY=86400000;
const MINUTE=60000;
const DELIVERY_WINDOW=3*3600000;
const DEFAULT_DELIVERY_DELAY=20;
export const DEFAULT_EMAIL={enabled:false,delivery_delay_minutes:DEFAULT_DELIVERY_DELAY,send_time:'20:00',timezone:'Asia/Kolkata',revision:0,slots:[{id:'morning',enabled:false,send_time:'08:00',start_time:'00:00',end_time:'08:00'},{id:'evening',enabled:false,send_time:'20:00',start_time:'00:00',end_time:'20:00'}]};
export const emptyEmail=()=>({settings:structuredClone(DEFAULT_EMAIL),subscribers:[],tokens:{},jobs:[],editions:{},attempts:[],quota:[]});
const hash=s=>createHash('sha256').update(s).digest('hex');
const iso=()=>new Date().toISOString();
const error=(message,status=400)=>Object.assign(new Error(message),{status});
const equal=(a,b)=>{const x=Buffer.from(String(a||'')),y=Buffer.from(String(b||''));return x.length===y.length&&timingSafeEqual(x,y);};
export function emailAddress(value){if(typeof value!=='string'||value.length>254||!/^[^\s<>@\x00-\x1f]+@[^\s<>@\x00-\x1f]+\.[^\s<>@\x00-\x1f]+$/.test(value.trim()))throw error('Enter a valid email address');return value.trim().toLowerCase();}
const settingKeys=['BREVO_API_KEY','BREVO_SENDER_EMAIL','EMAIL_OWNER_EMAIL','EMAIL_POSTAL_ADDRESS','EMAIL_TOKEN_SECRET','EMAIL_TASK_SECRET','EMAIL_WEBHOOK_SECRET'];
export function emailMissing(){return settingKeys.filter(k=>!process.env[k]||k.endsWith('SECRET')&&process.env[k].length<32);}
export const emailUnlocked=()=>process.env.EMAIL_DELIVERY_ENABLED==='true'&&!emailMissing().length&&process.env.NEWS69_RUNTIME_CONTEXT==='production'&&process.env.NEWS69_DELIVERY_CUTOVER_READY==='true';
function origin(){const url=new URL(process.env.NEWS69_PUBLIC_URL||process.env.URL||'https://news69-worker.kommasvjc.workers.dev');if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw error('Configure a canonical HTTPS website URL',503);return url.origin;}
export function opaqueToken(secret,purpose,generation,expires=''){const data=[purpose,generation,String(expires)].join('.');return generation+'.'+expires+'.'+createHmac('sha256',secret).update(data).digest('hex');}
function tokenFor(sub,purpose){return opaqueToken(process.env.EMAIL_TOKEN_SECRET||'preview-only',purpose,sub.generation,purpose==='confirm'?Math.floor(Date.parse(sub.confirmation_expires)/1000):'');}
function csrfCookie(request){const cookie=(request.headers.get('cookie')||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('__Host-news69_email='));return cookie?.slice('__Host-news69_email='.length)||'';}
function formToken(){const raw=randomBytes(24).toString('base64url')+'.'+(Date.now()+3600000);return raw+'.'+createHmac('sha256',process.env.NEWS69_ADMIN_BRIDGE_SECRET||'').update(raw).digest('base64url');}
function csrf(request){const supplied=request.headers.get('x-csrf-token')||'',cookie=csrfCookie(request),parts=cookie.split('.');if(request.headers.get('origin')!==new URL(request.url).origin||!equal(cookie,supplied)||parts.length!==3||Number(parts[1])<Date.now()||!equal(parts[2],createHmac('sha256',process.env.NEWS69_ADMIN_BRIDGE_SECRET||'').update(parts.slice(0,2).join('.')).digest('base64url')))throw error('Refresh the email form and try again',403);}
async function body(request,max=2048){const raw=await request.text();if(Buffer.byteLength(raw)>max)throw error('Request too large',413);let data;try{data=JSON.parse(raw);}catch{throw error('Supply JSON');}if(!data||typeof data!=='object'||Array.isArray(data))throw error('Supply a JSON object');return data;}
function clean(s){s.quota=s.quota.filter(x=>x.at>Date.now()-DAY);s.attempts=s.attempts.filter(x=>x.at>Date.now()-DAY);s.jobs=[...s.jobs.filter(j=>['pending','sending','claimed'].includes(j.status)),...s.jobs.filter(j=>!['pending','sending','claimed'].includes(j.status)&&Date.parse(j.created_at)>Date.now()-180*DAY).slice(-2500)].sort((a,b)=>String(a.created_at).localeCompare(String(b.created_at)));for(const [k,v]of Object.entries(s.editions))if(v<Date.now()-180*DAY)delete s.editions[k];}
async function brevo(path,payload,method=payload?'POST':'GET'){let res;try{res=await fetch('https://api.brevo.com/v3'+path,{method,headers:{'api-key':process.env.BREVO_API_KEY||'','Content-Type':'application/json',Accept:'application/json'},...(payload?{body:JSON.stringify(payload)}:{}),signal:AbortSignal.timeout(8000)});}catch{throw error('Email provider request unconfirmed',503);}let data={};try{data=await res.json();}catch{}return {ok:res.ok,status:res.status,data};}
export async function configureEmailWebhook(){
 if(emailMissing().length)throw error('Email setup is incomplete',503);
 const release=await lease('email:webhook-setup',60);if(!release)throw error('Webhook setup is already running',409);
 try{
  const url=origin()+'/api/email/webhook';
  const listed=await brevo('/webhooks?type=transactional');
  if(!listed.ok||!Array.isArray(listed.data.webhooks))throw error('Could not read email webhook configuration',503);
  const own=listed.data.webhooks.filter(w=>w.url===url&&w.type==='transactional');
  if(own.length>1)throw error('Multiple website callbacks exist; review them in Brevo',409);
  const payload={url,type:'transactional',description:'News69 delivery status',events:['sent','delivered','hardBounce','softBounce','blocked','spam','invalid','deferred','unsubscribed'],auth:{type:'bearer',token:process.env.EMAIL_WEBHOOK_SECRET}};
  const id=own[0]?.id;if(id!==undefined&&(!Number.isSafeInteger(id)||id<1))throw error('Invalid provider webhook identifier',503);
  const saved=await brevo(id?'/webhooks/'+id:'/webhooks',payload,id?'PUT':'POST');
  if(!saved.ok)throw error('Email webhook setup was rejected by the provider',503);
  const result={url,configured_at:iso()};await writeJSON('email:webhook-check',result);return result;
 }finally{await release();}
}
export async function verifyEmailProvider(ownerTest=false){
  if(emailMissing().length)throw error('Email setup is incomplete',503);
  const account=await brevo('/account');if(!account.ok)throw error('Could not verify the email provider',409);
  const plans=account.data.plan;
  if(!Array.isArray(plans)||account.data.enterprise||plans.some(p=>['subscription','payAsYouGo','reseller'].includes(p.type)))throw error('Only the Brevo free plan is enabled',409);
  const free=plans.find(p=>p.type==='free'&&p.creditsType==='sendLimit');
  if(!free||!Number.isInteger(free.credits)||free.credits<0||account.data.relay?.enabled!==true)throw error('Free transactional sending allowance is not verified',409);
  const senders=await brevo('/senders');if(!senders.ok)throw error('Could not verify the email sender',409);
  const active=(senders.data.senders||[]).filter(s=>s.active===true).map(s=>String(s.email).toLowerCase());
  if(!active.includes(process.env.BREVO_SENDER_EMAIL.toLowerCase()))throw error('Verify the configured sender in Brevo',409);
  const owner=active.includes(process.env.EMAIL_OWNER_EMAIL.toLowerCase());if(ownerTest&&!owner)throw error('The owner test address must be verified as a Brevo sender',409);
  const result={remaining:Math.min(300,free.credits),owner_verified:owner,checked_at:Date.now()};await writeJSON('email:provider-check',result);return result;
}
export async function emailStatus(){const s=await readJSON(KEY,emptyEmail()),check=await readJSON('email:provider-check',null);const recent=check&&Date.now()-check.checked_at<60000;const used=s.quota.filter(x=>x.at>Date.now()-DAY).length;const counts={};for(const sub of s.subscribers)counts[sub.status]=(counts[sub.status]||0)+1;return {settings:{...s.settings,delivery_delay_minutes:s.settings.delivery_delay_minutes ?? DEFAULT_DELIVERY_DELAY},subscribers:s.subscribers.length,confirmed:counts.confirmed||0,counts,deliveries:s.jobs.slice(-50).reverse().map(j=>({id:j.id,kind:j.kind,status:j.status,attempts:j.attempts,created_at:j.created_at,updated_at:j.updated_at,error:j.error,slot_id:j.slot_id})),allowance:{limit:300,reserved_24h:used,remaining_local:Math.max(0,300-used)},setup:{live_enabled:emailUnlocked(),missing:emailMissing(),provider_verified:Boolean(recent),owner_verified:Boolean(recent&&check.owner_verified),remaining:recent?Math.max(0,Math.min(check.remaining,300-used)):null},worker:await readJSON('email:worker-status',{status:'idle'})};}
export function validateEmailSettings(data,old){
  if(!Number.isInteger(data.revision)||data.revision!==old.revision)throw error('Email settings changed. Reload before saving.',409);
  if(typeof data.enabled!=='boolean'||typeof data.timezone!=='string'||data.timezone.length>64)throw error('Invalid sending settings');
  try{new Intl.DateTimeFormat('en',{timeZone:data.timezone}).format();}catch{throw error('Invalid timezone');}
  const slots=data.slots;if(!Array.isArray(slots)||slots.length!==2||new Set(slots.map(s=>s.id)).size!==2||slots.some(s=>!['morning','evening'].includes(s.id)||typeof s.enabled!=='boolean'||['send_time','start_time','end_time'].some(k=>!/^([01]\d|2[0-3]):[0-5]\d$/.test(s[k]||'')))||slots[0].send_time===slots[1].send_time)throw error('Choose two valid, different digest schedules');
  const delay=data.delivery_delay_minutes ?? old.delivery_delay_minutes ?? DEFAULT_DELIVERY_DELAY;
  if(!Number.isInteger(delay)||delay<0||delay>120)throw error('Choose a delivery delay from 0 to 120 minutes');
  return {enabled:data.enabled,delivery_delay_minutes:delay,timezone:data.timezone,slots:slots.map(s=>({id:s.id,enabled:s.enabled,send_time:s.send_time,start_time:s.start_time,end_time:s.end_time})),send_time:slots.find(s=>s.id==='evening').send_time,revision:old.revision+1};
}
function localParts(time,zone){return Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(time)).filter(p=>p.type!=='literal').map(p=>[p.type,p.value]));}
function zoned(time,zone){let value=time;for(let i=0;i<4;i++){const p=localParts(value,zone);const observed=Date.UTC(+p.year,+p.month-1,+p.day,+p.hour,+p.minute);const delta=time-observed;if(!delta)break;value+=delta;}return value;}
export function digestWindow(slot,zone,now=Date.now(),dayOffset=0){
 const p=localParts(now,zone),day=Date.UTC(+p.year,+p.month-1,+p.day)+dayOffset*DAY,minutes=t=>Number(t.slice(0,2))*60+Number(t.slice(3));
 const dueWall=day+minutes(slot.send_time)*60000;let endWall=day+minutes(slot.end_time)*60000;if(endWall>dueWall)endWall-=DAY;let startWall=Math.floor(endWall/DAY)*DAY+minutes(slot.start_time)*60000;if(startWall>=endWall)startWall-=DAY;
 return {day:new Date(day).toISOString().slice(0,10),due:zoned(dueWall,zone),start:zoned(startWall,zone),end:zoned(endWall,zone)};
}
function dueDigests(state,now=Date.now()){
 const {settings,editions}=state;
 if(!settings.enabled)return [];
 const delay=(settings.delivery_delay_minutes ?? DEFAULT_DELIVERY_DELAY)*MINUTE;
 return settings.slots.filter(slot=>slot.enabled).flatMap(slot=>[-1,0].flatMap(dayOffset=>{
  const window=digestWindow(slot,settings.timezone,now,dayOffset);
  const readyAt=window.due+delay;
  const id=window.day+':'+slot.id;
  return !editions[id]&&now>=readyAt&&now<readyAt+DELIVERY_WINDOW
   ? [{slot,window,id,expiresAt:readyAt+DELIVERY_WINDOW}] : [];
 }));
}
function hasReadyEmail(state,now=Date.now()){
 return state.jobs.some(job=>job.status==='pending'&&
  (Date.parse(job.expires_at)<=now||!job.available_at||Date.parse(job.available_at)<=now)||
  job.status==='sending'&&Date.parse(job.updated_at)<now-600000)||dueDigests(state,now).length>0;
}
export async function emailWorkDue(){
 return emailUnlocked()&&hasReadyEmail(await readJSON(KEY,emptyEmail()));
}
async function edition(slotId,settings,now=Date.now(),window){
 const slot=settings.slots.find(s=>s.id===slotId);if(!slot)throw error('Invalid digest slot');const w=window ?? digestWindow(slot,settings.timezone,now);
 const groups=await Promise.all(Array.from({length:8},(_,i)=>readJSON('history:'+new Date(now-i*DAY).toISOString().slice(0,10),[])));const current=await readJSON('news:current',{items:[]});const seen=new Set();
 const items=[...groups.flat(),...current.items].filter(item=>{const t=Date.parse(item.published_at||'');if(!Number.isFinite(t)||t<w.start||t>=w.end)return false;let u;try{u=new URL(item.url);if(!['http:','https:'].includes(u.protocol)||u.username||u.password)return false;}catch{return false;}const key=u.href.replace(/#.*$/,'');if(seen.has(key))return false;seen.add(key);return true;}).sort((a,b)=>String(b.published_at).localeCompare(a.published_at)).slice(0,5000);
 const site=await readJSON('admin:state',{});return {...w,items,name:site.settings?.name||'News 69',notice:site.settings?.notice||'Not investment advice.',slot_id:slotId,timezone:settings.timezone,window_start:new Date(w.start).toISOString(),window_end:new Date(w.end).toISOString(),cutoff:new Date(w.end).toISOString()};
}
const escape=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function renderEmail(job,data,sub={generation:'preview'},preview=false){
 const site=process.env.NEWS69_RUNTIME_CONTEXT==='production'?'https://news69.online':origin();
 const unsubscribe=tokenFor(sub,'unsubscribe'),confirmation=job.kind==='confirmation'?tokenFor(sub,'confirm'):'';
 const title=job.kind==='confirmation'?data.name+' — confirm your news subscription':(job.kind==='test'?'[TEST] ':'')+data.name+' — '+data.slot_id+' news';
 const all=data.items||[],short=all.slice(0,20),local=t=>new Intl.DateTimeFormat('en-IN',{timeZone:data.timezone||'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'}).format(new Date(t));
 const itemText=item=>[item.headline,item.source+' · '+local(item.published_at),item.summary||'',item.url].filter(Boolean).join('\n');
 const confirmUrl=site+'/email/confirm#token='+encodeURIComponent(confirmation),unsubUrl=site+'/email/unsubscribe#token='+encodeURIComponent(unsubscribe);
 const header=preview?'<p><b>Preview — no email sent</b></p>':'';
 const content=job.kind==='confirmation'?`<p>Confirm to receive the scheduled News69 digests. The link expires in 24 hours.</p><p><a href="${escape(confirmUrl)}">Confirm subscription</a></p><p>Ignore this email if you did not request it.</p>`:`<p>${escape(local(data.window_start))} – ${escape(local(data.window_end))} (${escape(data.timezone)}; end exclusive)</p>`+short.map(i=>`<article><h2 style="font-size:17px"><a href="${escape(i.url)}">${escape(i.headline)}</a></h2><p>${escape(i.source)} · ${escape(local(i.published_at))}</p>${i.summary?'<p>'+escape(i.summary)+'</p>':''}</article>`).join('')+`<p>${escape(data.notice)}</p><p><a href="${escape(unsubUrl)}">Unsubscribe</a></p>`;
 const html=`<!doctype html><html><body style="font:15px Arial;background:#f4f6fa;color:#142032;padding:24px"><main style="max-width:620px;margin:auto;background:white;padding:28px;border-radius:16px">${header}<h1>${escape(title)}</h1>${content}<hr><p>${escape(process.env.EMAIL_POSTAL_ADDRESS||'')}</p><a href="${escape(site)}">${escape(data.name)}</a></main></body></html>`;
 const payload={sender:{name:process.env.BREVO_SENDER_NAME||'News 69',email:process.env.BREVO_SENDER_EMAIL||''},to:[{email:job.recipient||'preview@example.invalid'}],subject:title,htmlContent:html,textContent:job.kind==='confirmation'?'Confirm your subscription: '+confirmUrl+'\nExpires in 24 hours. Ignore if not requested.':short.map(itemText).join('\n\n')+'\n\n'+data.notice+'\nUnsubscribe: '+unsubUrl+'\n'+(process.env.EMAIL_POSTAL_ADDRESS||''),tags:['news69-email','news69-'+job.id],headers:{idempotencyKey:job.id,'List-Unsubscribe':'<'+site+'/api/email/unsubscribe?token='+encodeURIComponent(unsubscribe)+'>','List-Unsubscribe-Post':'List-Unsubscribe=One-Click'}};
 if(all.length>20){const text=all.map(itemText).join('\n\n');if(Buffer.byteLength(text)>12000000)throw error('Complete digest exceeds safe attachment size');payload.attachment=[{name:'news69-'+data.slot_id+'-all-stories.txt',content:Buffer.from(text).toString('base64')}];}
 return payload;
}
function cancelFor(s,sub){for(const j of s.jobs)if(j.subscriber_id===sub.id&&j.status==='pending')j.status='cancelled';}
export async function emailPublic(request,path,context){
 if(path==='email/form'&&request.method==='GET') {if((process.env.NEWS69_ADMIN_BRIDGE_SECRET||'').length<32)throw error('Email form unavailable',503);const token=formToken();return jsonResponse({csrf:token,available:emailUnlocked()},200,{'Set-Cookie':`__Host-news69_email=${token}; Path=/; Max-Age=3600; Secure; HttpOnly; SameSite=Strict`});}
 const url=new URL(request.url);
 if(request.method!=='POST')throw error('Method not allowed',405);
 if(path==='email/webhook'){
  if(!process.env.EMAIL_WEBHOOK_SECRET||!equal(request.headers.get('authorization'),'Bearer '+process.env.EMAIL_WEBHOOK_SECRET))throw error('Unauthorized',401);
  const raw=await request.text();if(Buffer.byteLength(raw)>65536)throw error('Request too large',413);let events;try{events=JSON.parse(raw);}catch{throw error('Invalid provider events');}if(!Array.isArray(events))events=[events];if(events.length>100)throw error('Too many events');
  await mutateJSON(KEY,emptyEmail(),s=>{
    s.events||=[];
    for(const event of events){
      if(!event||typeof event!=="object")continue;
      const kind=String(event.event||"").toLowerCase().replace(/_/g,"");
      const states={request:"accepted",sent:"accepted",delivered:"delivered",hardbounce:"bounced",invalid:"bounced",invalidemail:"bounced",softbounce:"deferred",blocked:"bounced",spam:"complaint",complaint:"complaint",unsubscribe:"unsubscribed",unsubscribed:"unsubscribed",error:"failed",deferred:"deferred"};
      if(!states[kind])continue;
      const providerId=event["message-id"]||event.messageId;
      const rawTags=event.tags||event.tag||[],tags=Array.isArray(rawTags)?rawTags:[rawTags];
      const job=s.jobs.find(j=>providerId&&j.provider_id===providerId||tags.includes("news69-"+j.id));
      if(!job||job.recipient!==String(event.email||"").toLowerCase())continue;
      const id=hash(JSON.stringify([kind,providerId,event.id,event.ts_event,event.ts_epoch,event.email]));if(s.events.includes(id))continue;s.events.push(id);
      const terminal=["bounced","complaint","unsubscribed"],state=states[kind];
      if(!terminal.includes(job.status)&&(job.status!=="delivered"||terminal.includes(state)))Object.assign(job,{status:state,updated_at:iso(),error:terminal.includes(state)?kind:null});
      const sub=job.subscriber_id&&s.subscribers.find(x=>x.id===job.subscriber_id);
      if(sub&&terminal.includes(state)){if(!["bounced","complaint"].includes(sub.status))sub.status=state;sub.updated_at=iso();cancelFor(s,sub);}
    }
    s.events=s.events.slice(-3000);
  });return jsonResponse({ok:true});
 }
 const oneClick=path==='email/unsubscribe'&&url.searchParams.has('token');if(!oneClick)csrf(request);
 const data=oneClick?{token:url.searchParams.get('token')}:await body(request);
 if(path==='email/subscribe'){
  if(data.consent!==true)throw error('Tick the consent checkbox');const address=emailAddress(data.email);if(!emailUnlocked())throw error('Email signup is not enabled yet',503);const generic='If this address is eligible, a confirmation email will arrive. Please check your inbox and spam folder.';
  if(!data.website){await verifyEmailProvider();const actor=createHmac('sha256',process.env.EMAIL_TOKEN_SECRET).update(context?.ip||'unknown').digest('hex');
   await mutateJSON(KEY,emptyEmail(),s=>{clean(s);const now=Date.now();if(s.attempts.filter(x=>x.actor===actor&&x.at>now-3600000).length>=20||s.attempts.filter(x=>x.at>now-60000).length>=30)return;
    s.attempts.push({actor,at:now});let sub=s.subscribers.find(x=>x.email===address);
    if(sub&&(['confirmed','bounced','complaint'].includes(sub.status)||Date.parse(sub.last_confirmation||0)>now-3600000))return;
    if(!sub){if(s.subscribers.length>=5000)throw error('Signup capacity reached',503);sub={id:randomUUID(),email:address,created_at:iso()};s.subscribers.push(sub);}
    Object.assign(sub,{status:'pending',generation:randomBytes(16).toString('hex'),consent_at:iso(),consent_version:'news69-twice-daily-v2',confirmation_expires:new Date(now+DAY).toISOString(),last_confirmation:iso(),updated_at:iso()});
    sub.confirmation_hash=hash(tokenFor(sub,'confirm'));s.tokens[hash(tokenFor(sub,'unsubscribe'))]={subscriber_id:sub.id,generation:sub.generation};cancelFor(s,sub);
    s.jobs.push({id:randomUUID(),kind:'confirmation',subscriber_id:sub.id,generation:sub.generation,recipient:address,status:'pending',attempts:0,created_at:iso(),updated_at:iso(),expires_at:sub.confirmation_expires});
   });}
  return jsonResponse({message:generic},202);
 }
 if(!['email/confirm','email/unsubscribe'].includes(path))throw error('Not found',404);
 const token=typeof data.token==='string'&&data.token.length<=256?data.token:'';const confirmed=await mutateJSON(KEY,emptyEmail(),s=>{
  if(path==='email/confirm'){const sub=s.subscribers.find(x=>x.confirmation_hash===hash(token));if(sub&&sub.status==='pending'&&Date.parse(sub.confirmation_expires)>Date.now()){sub.status='confirmed';sub.confirmed_at=iso();sub.confirmation_hash=null;sub.updated_at=iso();return true;}}
  else {const entry=s.tokens[hash(token)];const sub=entry&&s.subscribers.find(x=>x.id===entry.subscriber_id&&x.generation===entry.generation);if(sub){if(!['bounced','complaint'].includes(sub.status))sub.status='unsubscribed';sub.unsubscribed_at=iso();sub.updated_at=iso();cancelFor(s,sub);}}
  return false;
 });
 return jsonResponse(path==='email/confirm'?{ok:confirmed,message:confirmed?'Your subscription is confirmed. You can unsubscribe at any time.':'This link is expired or already used. Request a fresh confirmation from Latest News.'}:{ok:true,message:'You are unsubscribed. No further digests will be sent.'});
}
export async function emailAdmin(request,path,data={}){
 if(path==='email')return jsonResponse(await emailStatus());
 if(path==='email/settings'){await mutateJSON(KEY,emptyEmail(),s=>{s.settings=validateEmailSettings(data,s.settings);for(const j of s.jobs)if(j.kind==='digest'&&j.status==='pending'&&(!s.settings.enabled||!s.settings.slots.some(slot=>slot.id===j.slot_id&&slot.enabled)))j.status='cancelled';});return jsonResponse(await emailStatus());}
 if(path==='email/check'){await verifyEmailProvider(true);return jsonResponse({ok:true,note:'Brevo free plan, sender and owner address verified.',state:await emailStatus()});}
 if(path==='email/webhook-setup'){await configureEmailWebhook();return jsonResponse({ok:true,note:'Authenticated delivery-status callback configured for this website. No email sent.'});}
 const url=new URL(request.url),slot=data.slot_id||url.searchParams.get('slot')||'evening';
 if(!['morning','evening'].includes(slot))throw error('Invalid digest slot');
 if(path==='email/preview'){
  const s=await readJSON(KEY,emptyEmail()),kind=url.searchParams.get('kind')||'digest';if(!['digest','confirmation'].includes(kind))throw error('Invalid preview kind');const doc=await edition(slot,s.settings);
  const output=renderEmail({id:'preview',kind},doc,{generation:'preview',confirmation_expires:new Date(Date.now()+DAY).toISOString()},true);
  if(url.searchParams.get('format')==='text')return new Response(doc.items.map(i=>[i.headline,i.source,i.published_at,i.summary,i.url].filter(Boolean).join('\n')).join('\n\n'),{headers:{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'}});
  return new Response(output.htmlContent,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'"}});
 }
 if(path==='email/test'){
  if(!emailUnlocked())throw error('Live delivery is locked. No email sent.',503);await verifyEmailProvider(true);if(!/^[a-f0-9-]{32,36}$/i.test(data.request_id||''))throw error('Invalid test request');
  const s=await readJSON(KEY,emptyEmail()),doc=await edition(slot,s.settings);if(!doc.items.length)throw error('No news matches the test window');const id='test-'+data.request_id;await writeJSON('email:edition:'+id,doc);
  await mutateJSON(KEY,emptyEmail(),s=>{clean(s);if(s.jobs.some(j=>j.id===id))return;if(s.jobs.filter(j=>j.kind==='test'&&Date.parse(j.created_at)>Date.now()-DAY).length>=3)throw error('At most three owner tests per 24 hours');s.jobs.push({id,kind:'test',slot_id:slot,recipient:emailAddress(process.env.EMAIL_OWNER_EMAIL),edition_id:id,status:'pending',attempts:0,created_at:iso(),updated_at:iso(),expires_at:new Date(Date.now()+1800000).toISOString()});});
  return jsonResponse({ok:true,note:'Owner test queued. It counts against the sending allowance.'},202);
 }
 throw error('Not found',404);
}
async function prepareDigests(){
 const s=await readJSON(KEY,emptyEmail());
 const now=Date.now();
 for(const {slot,window,id,expiresAt} of dueDigests(s,now)){
  const doc=await edition(slot.id,s.settings,now,window);
  if(!doc.items.length)continue;
  await writeJSON('email:edition:'+id,doc);
  await mutateJSON(KEY,emptyEmail(),v=>{clean(v);if(v.editions[id]||v.settings.revision!==s.settings.revision||!v.settings.enabled)return;v.editions[id]=Date.now();
   for(const sub of v.subscribers.filter(x=>x.status==='confirmed'))v.jobs.push({id:randomUUID(),kind:'digest',slot_id:slot.id,subscriber_id:sub.id,generation:sub.generation,recipient:sub.email,edition_id:id,status:'pending',attempts:0,created_at:iso(),updated_at:iso(),expires_at:new Date(expiresAt).toISOString()});
  });
 }
}
export async function runEmail(){
 if(!emailUnlocked())return {status:'paused',processed:0};
 if(!await emailWorkDue())return {status:'idle',processed:0};
 const release=await lease('email:worker',600);if(!release)return {status:'running'};
 let processed=0;
 try{
  await removeKey('email:deliveries:'+new Date(Date.now()-181*DAY).toISOString().slice(0,10));await verifyEmailProvider();await prepareDigests();const end=Date.now()+240000;
  for(let i=0;i<20&&Date.now()<end;i++){
   const provider=await verifyEmailProvider();if(provider.remaining<=0)break;
   const job=await mutateJSON(KEY,emptyEmail(),s=>{clean(s);const now=Date.now();
    for(const j of s.jobs){if(j.status==='sending'&&Date.parse(j.updated_at)<now-600000){j.status='uncertain';j.error='Worker stopped during send; not automatically repeated';}if(j.status==='pending'&&Date.parse(j.expires_at)<=now)j.status='expired';}
    if(s.quota.length>=300)return null;
    const j=s.jobs.find(j=>j.status==='pending'&&(!j.available_at||Date.parse(j.available_at)<=now));if(!j)return null;
    const sub=j.subscriber_id&&s.subscribers.find(x=>x.id===j.subscriber_id);
    if(j.subscriber_id&&(!sub||sub.generation!==j.generation||(j.kind==='confirmation'?sub.status!=='pending':sub.status!=='confirmed'))){j.status='cancelled';return {skip:true};}
    if(j.kind==='digest'&&(!s.settings.enabled||!s.settings.slots.some(x=>x.id===j.slot_id&&x.enabled))){j.status='cancelled';return {skip:true};}
    j.status='sending';j.attempts++;j.updated_at=iso();s.quota.push({id:j.id,at:now});return {...structuredClone(j),sub:structuredClone(sub||{generation:'test'})};
   });
   if(!job)break;if(job.skip)continue;
   const doc=job.kind==='confirmation'?{name:(await readJSON('admin:state',{})).settings?.name||'News 69'}:await readJSON('email:edition:'+job.edition_id,null);
   let outcome;
   if(!doc)outcome={status:'failed',error:'Edition unavailable'};
   else try{
    if(job.kind==='test')await verifyEmailProvider(true);
    const payload=renderEmail(job,doc,job.sub);
    if(job.kind==='test')payload.headers={IdempotencyKey:job.id.slice(5)};
    const response=await brevo('/smtp/email',payload);
    const providerCode=/^[a-z_]{1,48}$/.test(response.data?.code||'')?', '+response.data.code:'';
    outcome=response.ok&&response.data.messageId?{status:'sent',provider_id:response.data.messageId}:response.status===429?{status:'failed',error:'Provider rate limit; no automatic resend'}:response.status>=500||response.ok?{status:'uncertain',error:'Provider result unconfirmed; no automatic resend'}:{status:'failed',error:'Provider rejected request (HTTP '+response.status+providerCode+')'};
   }catch{outcome={status:'uncertain',error:'Delivery unconfirmed; no automatic resend'};}
   const record=await mutateJSON(KEY,emptyEmail(),s=>{const j=s.jobs.find(j=>j.id===job.id);if(j?.status==='sending')Object.assign(j,outcome,{updated_at:iso()});return structuredClone(j||null);});if(record)await mutateJSON('email:deliveries:'+iso().slice(0,10),[],rows=>{if(!rows.some(x=>x.id===record.id))rows.push(record);});processed++;
  }
  const result={status:'completed',processed,finished_at:iso()};await writeJSON('email:worker-status',result);return result;
 }finally{await release();}
}
