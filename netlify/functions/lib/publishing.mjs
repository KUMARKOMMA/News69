import {createHash,randomUUID} from 'node:crypto';
import {readJSON,mayHavePublishingWork} from './store.mjs';
import {mutateJSON,lease,SKIP_WRITE} from './atomic.mjs';
import {setTimeout as sleep} from 'node:timers/promises';
const KEY='publishing:state';
const DEFAULT={revision:0,enabled:false,channel:'news69k',chat_id:null,interval_minutes:0,format:'individual',publishers:[],region:'All',include_brief:true};
const fresh=()=>({config:{...DEFAULT},jobs:[],seen:{},baseline:true,next_send_at:0,audit:[]});
const initial=()=>({primary:fresh(),secondary:{...fresh(),config:{...DEFAULT,channel:''}}});
const iso=()=>new Date().toISOString();
const hash=x=>createHash('sha256').update(x).digest('hex');
export const publishingUnlocked=()=>process.env.NEWS69_PUBLISH_ENABLED==='true'&&Boolean(process.env.NEWS69_TELEGRAM_BOT_TOKEN)&&process.env.NEWS69_RUNTIME_CONTEXT==='production'&&process.env.NEWS69_DELIVERY_CUTOVER_READY==='true';
export function destination(value) {
  const text=String(value||'').trim().replace(/^@/,'');
  if(/^-[1-9]\d{0,15}$/.test(text)&&Math.abs(Number(text))<2**52)return text;
  if(/^[a-zA-Z][a-zA-Z0-9_]{4,31}$/.test(text))return text.toLowerCase();
  throw new Error('Enter a public username or negative group/channel ID');
}
export async function telegram(method,payload={}) {
  const token=process.env.NEWS69_TELEGRAM_BOT_TOKEN;
  if(!token)throw Object.assign(new Error('Telegram sender token is not configured'),{status:503});
  let response;
  try {response=await fetch(`https://api.telegram.org/bot${token}/${method}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(8000)});}
  catch {throw Object.assign(new Error('Telegram delivery unconfirmed'),{uncertain:true});}
  let data;try{data=await response.json();}catch{throw Object.assign(new Error('Telegram delivery unconfirmed'),{uncertain:true});}
  if (typeof data?.ok !== 'boolean' || (data.ok && (!response.ok || !data.result))) {
    throw Object.assign(new Error('Telegram delivery unconfirmed'), {uncertain:true});
  }
  if(!response.ok||!data.ok){const code=Number(data.error_code||response.status);throw Object.assign(new Error(code===429?'Telegram rate limit':`Telegram ${method} rejected (${code})`),{retry:data.parameters?.retry_after,code,uncertain:response.status>=500});}
  return data.result;
}
export async function checkDestination(value) {
  const channel=destination(value), chat=await telegram('getChat',{chat_id:channel.startsWith('-')?channel:'@'+channel});
  if(!['channel','group','supergroup'].includes(chat.type))throw new Error('Choose a channel or group, not a private user');
  if(channel.startsWith('-')?String(chat.id)!==channel:String(chat.username||'').toLowerCase()!==channel)throw new Error('Destination verification mismatch');
  const me = await telegram('getMe');
  let member;
  try {
    member = await telegram('getChatMember', { chat_id: chat.id, user_id: me.id });
  } catch (error) {
    if (error.code !== 400 && error.code !== 403) throw error;
    const handle = me.username ? '@' + me.username : 'the configured sender bot';
    const needed = chat.type === 'channel' ? 'as a channel administrator with Post Messages permission' : 'to the group with permission to send messages';
    throw Object.assign(new Error(`Telegram could not verify ${handle} in this destination. Add ${handle} ${needed}, then run Check again.`), { status: 422 });
  }
  let canPhoto=true;
  if(chat.type==='channel') {
    if(member.status!=='creator'&&!(member.status==='administrator'&&member.can_post_messages===true))throw new Error('The sender bot needs administrator posting permission');
  } else if(!['creator','administrator'].includes(member.status)) {
    const permissions=member.status==='restricted'?member:chat.permissions;
    const allowed=member.status==='restricted'?member.is_member===true&&member.can_send_messages===true:member.status==='member'&&permissions?.can_send_messages===true;
    if(!allowed)throw new Error('The bot needs group membership and permission to send messages');
    canPhoto=permissions?.can_send_photos===true;
  }
  return {channel,chat_id:chat.id,chat_type:chat.type,can_send_photos:canPhoto};
}
function statusOne(v) {
  const counts={};for(const j of v.jobs)counts[j.status]=(counts[j.status]||0)+1;
  return {config:v.config,counts,baseline_pending:v.baseline,audit:v.audit.slice(0,20),history:v.jobs.slice(-20).reverse().map(j=>({id:j.id,status:j.status,channel:j.channel,created_at:j.created_at/1000,error:j.error,message_id:j.message_id}))};
}
export async function publishingStatus() {
  const s=await readJSON(KEY,initial());const destinations=Object.fromEntries(['primary','secondary'].map(k=>[k,statusOne(s[k]||initial()[k])]));
  return {...destinations.primary,destinations,delivery_unlocked:publishingUnlocked(),enabled_any:Object.values(destinations).some(v=>v.config.enabled)};
}
const plain=(x,n)=>String(x||'').replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim().slice(0,n);
export function story(item) {
  let url;try{url=new URL(item.url);if(!['https:','http:'].includes(url.protocol)||url.username||url.password)return null;}catch{return null;}
  if(!item.headline)return null;
  url.hash='';for(const k of [...url.searchParams.keys()])if(k.startsWith('utm_'))url.searchParams.delete(k);
  const headline=plain(item.headline,240),brief=['publisher_excerpt','article_metadata','article_extract'].includes(item.summary_kind)?plain(item.summary,220):'';
  let image=null;try{const p=new URL(item.image_url);if(p.protocol==='https:'&&!p.username&&!p.password&&!p.port)image=p.href;}catch{}
  return {headline,url:item.url,source:plain(item.source,80),source_id:item.source_id,region:item.region,brief,image_url:image,keys:[hash(url.href.replace(/\/$/,'')),hash(headline.toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim())]};
}
function selected(items,c){return items.map(story).filter(x=>x&&(!c.publishers.length||c.publishers.includes(x.source_id))&&(c.region==='All'||x.region===c.region));}
function textFor(item,c){return [item.headline,item.source+' · '+item.region,c.include_brief?item.brief:''].filter(Boolean).join('\n\n');}
function payload(items,c){return {text:items.map((s,i)=>(c.format==='digest'?(i+1)+'. ':'')+textFor(s,c)).join('\n\n—\n\n')+'\n\nNews69 RSS · #N69RSS',image_url:items.find(x=>x.image_url)?.image_url||null,buttons:items.map((s,i)=>({text:(c.format==='digest'?(i+1)+'. ':'')+'Read on '+s.source,url:s.url}))};}
export async function publishingAction(data) {
  const target=data.target||'primary';if(!['primary','secondary'].includes(target))throw new Error('Invalid destination');
  if(data.action==='preview') {
    const latest=await readJSON('news:current',{items:[]});const c={...DEFAULT,...data.config};const posts=selected(latest.items,c).slice(0,3).map(s=>({text:textFor(s,c),url:s.url,label:'Read on '+s.source,image_url:s.image_url}));
    return {posts,text:posts.map(p=>p.text+'\n\nNews69 RSS · #N69RSS').join('\n\n[Next post]\n\n')||'No saved news matches these filters.'};
  }
  if(data.action==='check')return {ok:true,...await checkDestination(data.channel),note:'Destination and posting permission verified.'};
  if(data.action!=='settings')throw new Error('Invalid publishing action');
  const c=data.config;
  if(!c||typeof c.enabled!=='boolean'||typeof c.include_brief!=='boolean'||!['individual','digest'].includes(c.format)||!['All','India','US','Europe','Asia','Macro'].includes(c.region)||![0,5,15,30,60].includes(c.interval_minutes)||!Array.isArray(c.publishers)||c.publishers.length>40||c.publishers.some(x=>!String(x).match(/^[a-z][a-z0-9_-]{0,39}$/)))throw new Error('Invalid publishing configuration');
  const current=await readJSON(KEY,initial());
  const verified=!c.enabled&&(!c.channel&&!current[target].config.channel||c.channel&&destination(c.channel)===current[target].config.channel)?{channel:current[target].config.channel,chat_id:current[target].config.chat_id}:await checkDestination(c.channel);
  await mutateJSON(KEY,initial(),s=>{
    s[target]||=initial()[target];const v=s[target],old=v.config;
    if(c.revision!==old.revision)throw Object.assign(new Error('Settings changed. Reload before saving.'),{status:409});
    const next={...c,...verified,publishers:[...new Set(c.publishers)].sort(),revision:old.revision+1};
    const timingOnly=Object.keys(DEFAULT).filter(k=>!['interval_minutes','revision'].includes(k)).every(k=>JSON.stringify(next[k])===JSON.stringify(old[k]));
    for(const j of v.jobs)if(j.status==='pending'){if(timingOnly)j.revision=next.revision;else j.status='cancelled';}
    if(!timingOnly&&next.enabled)v.baseline=true;
    if(timingOnly)v.next_send_at=Math.max(0,...v.jobs.map(j=>j.claimed_at||0))+Math.max(1100,next.interval_minutes*60000);
    v.config=next;v.audit=[{at:iso(),action:next.enabled?'Publishing enabled':'Publishing paused',channel:next.channel},...v.audit].slice(0,100);
  });
  return publishingStatus();
}
export async function enqueuePublishing(items) {
  if(!publishingUnlocked())return;
  await mutateJSON(KEY,initial(),s=>{
    for(const target of ['primary','secondary']){
      const v=s[target]||=initial()[target],c=v.config;if(!c.enabled)continue;
      const now=Date.now();v.seen=Object.fromEntries(Object.entries(v.seen).filter(([,t])=>t>now-8*86400000));
      const fresh=[];
      for(const item of selected(items.filter(article => !article.archive_only && !article.stale),c)){
        const seen=item.keys.some(k=>v.seen[k]);for(const k of item.keys)v.seen[k]=now;
        if(!seen&&!v.baseline)fresh.push(item);
      }
      v.baseline=false;
      const groups=[];
      for(const item of fresh){const group=groups.at(-1);const test=group&&payload([...group,item],c);if(c.format==='digest'&&group&&group.length<10&&test.text.length<(test.image_url?1000:3500))group.push(item);else groups.push([item]);}
      for(const group of groups)v.jobs.push({id:randomUUID(),revision:c.revision,channel:c.channel,chat_id:c.chat_id,can_send_photos:c.can_send_photos,...payload(group,c),status:'pending',created_at:now,due_at:now,attempts:0});
      // Apply the history limit only to finished jobs. In-flight jobs must still
      // exist when the provider replies, even if more news has arrived meanwhile.
      const active = job => job.status === 'pending' || job.status === 'sending';
      const recent = v.jobs.filter(job => !active(job) && job.created_at > now - 8 * 86400000).slice(-300);
      const keep = new Set(recent);
      v.jobs = v.jobs.filter(job => active(job) || keep.has(job));
    }
  });
}
const BULK_DESTINATION = 'secondary';
const BULK_CHANNEL = 'news69k';
const BULK_MINUTE_LIMIT = 10;
const BULK_WINDOW_LIMIT = 40;
const MINUTE_MS = 60_000;
const SEND_SPACING_MS = 1_600;
const BULK_SEND_BUDGET_MS = 35_000;

function isBulkDestination(target, config) {
  return target === BULK_DESTINATION && config.channel === BULK_CHANNEL && config.interval_minutes === 0;
}

function claimPublishingJob(state, target, {notBefore, skipBulk, bulkMinute}, now, previous) {
  const destination = state[target] ||= initial()[target];
  // Save the last receipt and reserve at most ONE next job in the same CAS.
  // On conflict only the state change is retried, never the Telegram call.
  if (previous) {
    const {job, result} = previous;
    const stored = destination.jobs.find(item => item.id === job.id);
    if (!stored || stored.status !== 'sending' || stored.claimed_at !== job.claimed_at) return SKIP_WRITE;
    Object.assign(stored, result.outcome);
    if (result.retryUntil) destination.next_send_at = Math.max(destination.next_send_at, result.retryUntil);
    if (previous.finish || !destination.config.enabled || destination.config.revision !== job.revision) return null;
  } else if (!destination.config.enabled) return SKIP_WRITE;
  const bulk = bulkMinute !== null;
  const eligibleDestination = isBulkDestination(target, destination.config);
  const noJob = previous ? null : SKIP_WRITE;
  if ((bulk && !eligibleDestination) || (skipBulk && eligibleDestination)) return noJob;

  let recovered = Boolean(previous);
  for (const job of destination.jobs) {
    if (job.status !== 'sending' || job.claimed_at >= now - 90_000) continue;
    job.status = 'uncertain';
    job.error = 'Worker stopped during send; not automatically repeated';
    recovered = true;
  }

  const idle = recovered ? null : SKIP_WRITE;
  if (!previous && destination.next_send_at > now) return idle;
  let windowStart;
  if (bulk) {
    if (previous ? destination.last_bulk_minute !== bulkMinute : destination.last_bulk_minute >= bulkMinute) return idle;
    windowStart = (bulkMinute - bulkMinute % 5) * MINUTE_MS;
    const claimed = destination.bulk_window_start === windowStart
      ? destination.bulk_window_count
      : destination.jobs.filter(job => job.claimed_at >= windowStart).length;
    if (claimed >= BULK_WINDOW_LIMIT) return idle;
  }
  const job = destination.jobs.find(item =>
    item.status === 'pending' && item.due_at <= now &&
    item.revision === destination.config.revision && item.created_at >= notBefore
  );
  if (!job) return idle;
  job.status = 'sending';
  job.claimed_at = now;
  job.attempts++;
  if (bulk) {
    if (destination.bulk_window_start !== windowStart) {
      destination.bulk_window_start = windowStart;
      destination.bulk_window_count = destination.jobs.filter(job => job.claimed_at >= windowStart).length;
    } else {
      destination.bulk_window_count++;
    }
    destination.last_bulk_minute = bulkMinute;
  }
  destination.next_send_at = now + Math.max(1100, destination.config.interval_minutes * MINUTE_MS);
  return structuredClone(job);
}

async function sendPublishingJob(job) {
  try {
    const options = {
      chat_id: job.chat_id,
      reply_markup: {inline_keyboard: job.buttons.map(button => [button])},
      protect_content: false,
    };
    let sent;
    if (job.image_url && job.can_send_photos !== false) {
      try {
        sent = await telegram('sendPhoto', {...options, photo: job.image_url, caption: job.text});
      } catch (error) {
        if (error.code !== 400 || error.uncertain) throw error;
      }
    }
    if (!sent) {
      sent = await telegram('sendMessage', {...options, text: job.text, link_preview_options: {is_disabled: true}});
    }
    if (!Number.isSafeInteger(sent?.message_id) || sent.message_id <= 0) {
      return {outcome: {status:'uncertain', error:'Missing Telegram receipt; not automatically resent'}};
    }
    return {outcome: {status: 'sent', message_id: sent.message_id}};
  } catch (error) {
    const retryUntil = !error.uncertain && error.code === 429
      ? Date.now() + ((Number(error.retry) || 60) + 1) * 1_000 : 0;
    if (retryUntil && job.attempts < 5) {
      return {outcome: {status: 'pending', due_at: retryUntil, error: 'Telegram rate limit'}, retryUntil};
    }
    return {
      outcome: {
        status: error.uncertain ? 'uncertain' : 'failed',
        error: error.uncertain ? 'Delivery unconfirmed; not automatically resent' : 'Telegram rejected the request',
      },
      retryUntil,
      stop: [401, 403].includes(error.code),
    };
  }
}

export async function runPublishing({notBefore = 0, skipBulk = false, bulkMinute = null, maxPosts = BULK_MINUTE_LIMIT} = {}) {
  if (!publishingUnlocked()) return {status: 'paused'};
  const bulk = bulkMinute !== null;
  const windowEnd = bulk ? (bulkMinute - bulkMinute % 5 + 5) * MINUTE_MS : Infinity;
  // A delayed cron event can still use its slot, but it cannot start another cycle.
  if (bulk && Date.now() >= (bulkMinute + 1) * MINUTE_MS) {
    return {status: 'expired'};
  }
  if (!await mayHavePublishingWork(bulk ? BULK_DESTINATION : null)) return {status:'completed',processed:0};
  const release = await lease('publishing:worker', 90);
  if (!release) return {status: 'running'};
  let processed = 0;
  try {
    for (const target of bulk ? [BULK_DESTINATION] : ['primary', 'secondary']) {
      const options = {notBefore, skipBulk, bulkMinute};
      const update = previous => mutateJSON(KEY, initial(), state =>
        claimPublishingJob(state, target, options, Date.now(), previous), target);
      const limit = bulk ? Math.min(maxPosts, BULK_MINUTE_LIMIT) : 1;
      if (limit < 1) continue;
      const deadline = bulk ? Math.min(windowEnd, Date.now() + BULK_SEND_BUDGET_MS) : Infinity;
      let job = await update(null);
      let nextAttempt = 0;
      for (let i = 0; job && i < limit; i++) {
        const delay = nextAttempt - Date.now();
        if (delay > 0) await sleep(delay);
        if (Date.now() >= deadline) {
          // No external call was started for this reservation.
          await mutateJSON(KEY, initial(), state => {
            const dest = state[target], stored = dest.jobs.find(item => item.id === job.id);
            if (!stored || stored.status !== 'sending' || stored.claimed_at !== job.claimed_at) return SKIP_WRITE;
            stored.status = stored.revision === dest.config.revision ? 'pending' : 'cancelled';
            stored.attempts--;
            delete stored.claimed_at;
          }, target);
          break;
        }
        nextAttempt = Date.now() + SEND_SPACING_MS;
        const result = await sendPublishingJob(job);
        processed++;
        const finish = i+1 >= limit || nextAttempt >= deadline || Date.now() >= deadline ||
          result.stop || result.retryUntil || result.outcome.status === 'uncertain';
        job = await update({job, result, finish});
      }
    }
    return {status: 'completed', processed};
  } finally {
    await release();
  }
}
