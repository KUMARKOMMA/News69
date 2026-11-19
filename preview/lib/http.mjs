import {createHash} from 'node:crypto';
import {session,publicProfile,authAction} from './auth.mjs';
import {handle,ApiError} from './messenger-core.mjs';
import {postgresAdapter} from './postgres.mjs';
export function json(data,status=200,cookie){const headers={'Content-Type':'application/json','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow'};if(cookie)headers['Set-Cookie']=cookie;return new Response(JSON.stringify(data),{status,headers})}
export async function messenger(request,context,pool){
 if(!['deploy-preview','branch-deploy','dev'].includes(context.deploy?.context))return json({error:'This feature is available only on the separate preview.'},404);
 try{
  const method=request.method,u=new URL(request.url);if(!['GET','POST'].includes(method))return json({error:'Method not allowed.'},405);
  let input={};if(method==='POST'){
   if(request.headers.get('origin')!==u.origin||request.headers.get('sec-fetch-site')==='cross-site')return json({error:'Invalid request origin.'},403);
   if(!request.headers.get('content-type')?.includes('application/json'))return json({error:'JSON required.'},415);
   const raw=await request.text();if(raw.length>16000)return json({error:'Request is too large.'},413);try{input=JSON.parse(raw)}catch{return json({error:'Invalid JSON.'},400)}
  }
  const action=method==='GET'?u.searchParams.get('action'):input.action;
  if(method==='POST'&&['signup','login','guest'].includes(action)){const a=await authAction(pool,request,input,context);return json(a.data,200,a.cookie)}
  const me=await session(pool,request);
  if(method==='GET'&&action==='bootstrap')return json({profile:publicProfile(me),csrf:me?.csrf||null});
  if(!me)return json({error:'Sign in to Messenger first.'},401);
  if(method==='POST'&&request.headers.get('x-csrf-token')!==me.csrf)return json({error:'Your session changed. Reopen Messenger and retry.'},403);
  if(action==='logout'&&method==='POST'){const a=await authAction(pool,request,input,context);return json(a.data,200,a.cookie)}
  if(action==='profile')return json({error:'Profiles are created with preview registration.'},400);
  if(method==='GET'&&action==='state'){
   const db=postgresAdapter(pool),base=new URL(u);base.searchParams.set('action','conversations');const result=await handle(db,me.user_id,'GET',base);const id=u.searchParams.get('id');const current=result.conversations.find(c=>c.id===id);
   if(current&&current.status==='accepted'&&!current.blocked){base.searchParams.set('action','messages');base.searchParams.set('id',id);Object.assign(result,await handle(db,me.user_id,'GET',base))}
   const etag='"'+createHash('sha256').update(me.user_id+JSON.stringify(result)).digest('hex')+'"';
   if(request.headers.get('if-none-match')===etag)return new Response(null,{status:304,headers:{ETag:etag,'Cache-Control':'private, no-store'}});
   const response=json(result);response.headers.set('ETag',etag);return response;
  }
  const result=await handle(postgresAdapter(pool),me.user_id,method,u,input);return json(result);
 }catch(e){if(e instanceof ApiError)return json({error:e.message},e.status);console.error('Preview messenger request failed:',e.code||e.name||'Error');return json({error:'Preview messaging is temporarily unavailable. Please retry.'},503)}
}
