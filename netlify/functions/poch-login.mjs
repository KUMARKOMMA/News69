import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import {mutateJSON} from './lib/atomic.mjs';
import {jsonResponse} from './lib/store.mjs';
import {createOwnerSession} from './admin.mjs';
export const config={rateLimit:{windowLimit:10,windowSize:60,aggregateBy:['ip','domain']}};
const hash=s=>createHash('sha256').update(s).digest('hex');
const equal=(a,b)=>{const x=Buffer.from(a||''),y=Buffer.from(b||'');return x.length===y.length&&timingSafeEqual(x,y);};
export default async request=>{
 const secret=process.env.POCH_NEWS69_SECRET||'',owner=process.env.POCH_NEWS69_OWNER_ID||'';
 if(secret.length<32||!/^\d{1,20}$/.test(owner))return jsonResponse({error:{message:'Owner bot login is not configured'}},503);
 if(request.method!=='POST')return new Response(null,{status:405,headers:{Allow:'POST'}});
 try{
  const raw=await request.text();if(Buffer.byteLength(raw)>2048)return jsonResponse({error:{message:'Invalid request size'}},413);
  let data;try{data=JSON.parse(raw);}catch{return jsonResponse({error:{message:'Invalid request'}},400);}
  const path=new URL(request.url).pathname.split('/').at(-1);
  if(path==='tickets'){
   if(!equal(request.headers.get('authorization'),'Bearer '+secret))return jsonResponse({error:{message:'Unauthorized'}},401);
   if(data?.owner!==owner)return jsonResponse({error:{message:'Owner rejected'}},403);
   const ticket=randomBytes(32).toString('base64url');
   await mutateJSON('admin:poch-ticket',{attempts:[]},value=>{value.attempts=(value.attempts||[]).filter(t=>t>Date.now()-60000);if(value.attempts.length>=10)throw Object.assign(new Error('Please wait before requesting another link'),{status:429});value.attempts.push(Date.now());value.ticket_hash=hash(ticket);value.expires_at=Date.now()+60000;});
   return jsonResponse({ticket,expires_in:60});
  }
  if(path==='session'){
   if(request.headers.get('origin')!==new URL(request.url).origin)return jsonResponse({error:{message:'Origin rejected'}},403);
   if(typeof data?.ticket!=='string'||!/^[A-Za-z0-9_-]{32,128}$/.test(data.ticket))return jsonResponse({error:{message:'Invalid owner ticket'}},401);
   const accepted=await mutateJSON('admin:poch-ticket',{attempts:[]},value=>{if(value.expires_at<=Date.now()||!equal(value.ticket_hash,hash(data.ticket)))return false;value.ticket_hash='';value.expires_at=0;return true;});
   if(!accepted)return jsonResponse({error:{message:'Expired or already used owner ticket'}},401);
   return await createOwnerSession('Telegram owner');
  }
  return jsonResponse({error:{message:'Not found'}},404);
 }catch(e){return jsonResponse({error:{message:e.status?e.message:'Sign-in could not complete'}},e.status||503);}
};
