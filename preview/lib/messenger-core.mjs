const DAY=86400000;
export class ApiError extends Error{constructor(status,message){super(message);this.status=status}}
function fail(status,message){throw new ApiError(status,message)}
const str=(x,max)=>typeof x==='string'?x.trim().slice(0,max):'';
export function sanitizeArticle(value){if(!value)return null;let u;try{u=new URL(value.url)}catch{fail(400,'A valid original article link is required.')}if(!['https:','http:'].includes(u.protocol)||u.username||u.password)fail(400,'Only safe web article links can be shared.');const title=str(value.title,300),source=str(value.source,100);if(!title||!source||u.href.length>2048)fail(400,'A headline and publisher are required.');return {title,source,url:u.href}}
export async function handle(db,user,method,url,input={}){
 if(!user)fail(401,'Sign in to continue.');if(!db)fail(503,'Preview storage is temporarily unavailable.');
 const now=Date.now();const one=(s,...v)=>db.prepare(s).bind(...v).first();const all=async(s,...v)=>(await db.prepare(s).bind(...v).all()).results;
 const run=(s,...v)=>db.prepare(s).bind(...v).run();
 const me=await one('SELECT * FROM preview_m_profiles WHERE user_id=?',user);
 const action=method==='GET'?url.searchParams.get('action'):input.action;
 if(method==='GET'&&action==='bootstrap')return {profile:me?{username:me.username,displayName:me.display_name}:null};
 if(method==='POST'&&action==='profile'){
  const username=str(input.username,25).toLowerCase(),name=str(input.displayName,60);
  if(!/^[a-z][a-z0-9_]{2,23}$/.test(username)||!name)fail(400,'Choose a name and a username of 3–24 letters, numbers or underscores, starting with a letter.');
  if(me)fail(409,'Your profile is already created.');
  if(await one('SELECT user_id FROM preview_m_profiles WHERE username=?',username))fail(409,'That username is already taken.');
  try{await db.batch([db.prepare('INSERT INTO preview_m_profiles(user_id,username,display_name,created_at) VALUES(?,?,?,?)').bind(user,username,name,now),db.prepare('INSERT INTO preview_m_conversations(id,requester,recipient,pair_key,status,created_at,requester_read,recipient_read) VALUES(?,?,?,?,?,?,?,?)').bind(crypto.randomUUID(),user,user,JSON.stringify([user,user]),'accepted',now,now,now)])}catch(e){if(String(e).includes('UNIQUE'))fail(409,'That profile or username already exists.');throw e}
  return {ok:true};
 }
 if(!me)fail(403,'Create your profile first.');
 async function getConversation(id){const c=await one('SELECT * FROM preview_m_conversations WHERE id=? AND (requester=? OR recipient=?)',str(id,80),user,user);if(!c)fail(404,'Conversation not found.');return c}
 const other=c=>c.requester===user?c.recipient:c.requester;
 async function blocked(c){return !!await one('SELECT id FROM preview_m_blocks WHERE (blocker=? AND blocked=?) OR (blocker=? AND blocked=?)',user,other(c),other(c),user)}
 if(method==='GET'&&action==='search'){
  const q=str(url.searchParams.get('q'),24).toLowerCase();if(!/^[a-z][a-z0-9_]{2,23}$/.test(q))return {people:[]};
  return {people:await all('SELECT username,display_name AS displayName FROM preview_m_profiles WHERE username=? AND user_id!=? AND user_id NOT IN (SELECT blocked FROM preview_m_blocks WHERE blocker=?) AND user_id NOT IN (SELECT blocker FROM preview_m_blocks WHERE blocked=?) LIMIT 1',q,user,user,user)};
 }
 if(method==='GET'&&action==='conversations'){
  const rows=await all(`SELECT c.*,p.username,p.display_name,(SELECT COUNT(*) FROM preview_m_messages m WHERE m.conversation_id=c.id AND m.sender!=? AND m.expires_at>? AND m.created_at>CASE WHEN c.requester=? THEN c.requester_read ELSE c.recipient_read END) AS unread,(SELECT MAX(created_at) FROM preview_m_messages m WHERE m.conversation_id=c.id AND m.expires_at>?) AS last_message FROM preview_m_conversations c JOIN preview_m_profiles p ON p.user_id=CASE WHEN c.requester=? THEN c.recipient ELSE c.requester END WHERE (c.requester=? OR c.recipient=?) ORDER BY last_message DESC NULLS LAST,c.created_at DESC LIMIT 100`,user,now,user,now,user,user,user);
  const blockRows=await all('SELECT blocker,blocked FROM preview_m_blocks WHERE blocker=? OR blocked=?',user,user);const blockedUsers=new Set(blockRows.map(b=>b.blocker===user?b.blocked:b.blocker));return {conversations:rows.map(c=>({id:c.id,username:c.username,displayName:c.display_name,status:c.status,incoming:c.recipient===user&&c.requester!==user,self:c.requester===c.recipient,unread:c.unread,blocked:blockedUsers.has(other(c))}))};
 }
 if(method==='POST'&&action==='request'){
  const p=await one('SELECT user_id FROM preview_m_profiles WHERE username=?',str(input.username,24).toLowerCase());if(!p)fail(404,'No profile found for that username.');if(p.user_id===user)fail(400,'Use Notes to self.');
  const pair=JSON.stringify([user,p.user_id].sort());const existing=await one('SELECT * FROM preview_m_conversations WHERE pair_key=?',pair);if(existing){if(await blocked(existing))fail(403,'This conversation is unavailable.');return {id:existing.id,status:existing.status}}
  if(await one('SELECT id FROM preview_m_blocks WHERE (blocker=? AND blocked=?) OR (blocker=? AND blocked=?)',user,p.user_id,p.user_id,user))fail(403,'This conversation is unavailable.');
  const n=await one('SELECT COUNT(*) AS n FROM preview_m_conversations WHERE requester=? AND created_at>? AND requester!=recipient',user,now-DAY);if(n.n>=10)fail(429,'You can send up to 10 new chat requests per day.');
  const id=crypto.randomUUID();await run('INSERT INTO preview_m_conversations(id,requester,recipient,pair_key,status,created_at) VALUES(?,?,?,?,?,?)',id,user,p.user_id,pair,'pending',now);return {id,status:'pending'};
 }
 if(method==='GET'&&action==='messages'){
  const c=await getConversation(url.searchParams.get('id'));if(c.status!=='accepted'||await blocked(c))fail(403,'This conversation is not available for messaging.');
  const before=Number(url.searchParams.get('before')||0),beforeId=str(url.searchParams.get('beforeId'),80);if(!Number.isFinite(before)||before<0)fail(400,'Invalid message cursor.');const rows=await all('SELECT id,sender,body,article,created_at FROM preview_m_messages WHERE conversation_id=? AND expires_at>? AND (?::bigint=0 OR created_at<? OR (created_at=? AND id<?)) ORDER BY created_at DESC,id DESC LIMIT 51',c.id,now,before,before,before,beforeId);
  const hasMore=rows.length>50;return {messages:rows.slice(0,50).reverse().map(m=>({id:m.id,mine:m.sender===user,text:m.body,article:m.article?JSON.parse(m.article):null,time:m.created_at})),hasMore};
 }
 if(method==='POST'){
  const c=await getConversation(input.id);
  if(action==='accept'||action==='decline'){if(c.recipient!==user||c.requester===user||c.status!=='pending')fail(403,'Only the recipient can respond to a pending request.');if(await blocked(c))fail(403,'This conversation is unavailable.');await run('UPDATE preview_m_conversations SET status=? WHERE id=?',action==='accept'?'accepted':'declined',c.id);return {ok:true}}
  if(action==='block'){if(other(c)===user)fail(400,'You cannot block yourself.');await run('INSERT OR IGNORE INTO preview_m_blocks(id,blocker,blocked,created_at) VALUES(?,?,?,?)',crypto.randomUUID(),user,other(c),now);return {ok:true}}
  if(action==='unblock'){await run('DELETE FROM preview_m_blocks WHERE blocker=? AND blocked=?',user,other(c));return {ok:true}}
  if(action==='report'){const reason=str(input.reason,1000);if(reason.length<5)fail(400,'Please describe the issue.');const count=await one('SELECT COUNT(*) AS n FROM preview_m_reports WHERE reporter=? AND created_at>?',user,now-DAY);if(count.n>=5)fail(429,'Report limit reached for today.');await run('INSERT INTO preview_m_reports(id,reporter,conversation_id,reason,created_at) VALUES(?,?,?,?,?)',crypto.randomUUID(),user,c.id,reason,now);return {ok:true}}
  if(c.status!=='accepted'||await blocked(c))fail(403,'The recipient must accept, and neither person can be blocked.');
  if(action==='read'){const field=c.requester===user?'requester_read':'recipient_read';const seen=Number(input.seen);if(!Number.isFinite(seen)||seen<0)fail(400,'Invalid read receipt.');await run(`UPDATE preview_m_conversations SET ${field}=GREATEST(${field},?) WHERE id=?`,Math.min(seen,now),c.id);return {ok:true}}
  if(action==='send'){
   const body=str(input.text,2000),article=sanitizeArticle(input.article);if(!body&&!article)fail(400,'Write a message or choose a news story.');
   const clientId=str(input.clientId,80);if(!/^[a-zA-Z0-9-]{16,80}$/.test(clientId))fail(400,'Missing message identifier.');
   const duplicate=await one('SELECT id,conversation_id FROM preview_m_messages WHERE sender=? AND client_id=?',user,clientId);if(duplicate){if(duplicate.conversation_id!==c.id)fail(409,'Message identifier already used.');return {ok:true,id:duplicate.id}}
   const n=await one('SELECT COUNT(*) AS n FROM preview_m_messages WHERE sender=? AND created_at>?',user,now-60000);if(n.n>=20)fail(429,'Please wait a moment. Limit: 20 messages per minute.');
   const id=crypto.randomUUID();await db.batch([db.prepare('DELETE FROM preview_m_messages WHERE id IN (SELECT id FROM preview_m_messages WHERE expires_at<? LIMIT 500)').bind(now),db.prepare('INSERT INTO preview_m_messages(id,conversation_id,sender,body,article,created_at,expires_at,client_id) VALUES(?,?,?,?,?,?,?,?)').bind(id,c.id,user,body,article?JSON.stringify(article):null,now,now+30*DAY,clientId)]);return {ok:true,id};
  }
 }
 fail(400,'Unknown action.');
}
