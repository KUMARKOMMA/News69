import {randomBytes,createHash,scrypt as nativeScrypt,timingSafeEqual,randomUUID} from 'node:crypto';
import {promisify} from 'node:util';
import {ApiError} from './messenger-core.mjs';
const scrypt=promisify(nativeScrypt),COOKIE='__Host-news69-preview-chat';
const hash=v=>createHash('sha256').update(v).digest('hex');
export async function passwordHash(password,salt){return Buffer.from(await scrypt(password,salt,64,{N:32768,r:8,p:1,maxmem:64*1024*1024})).toString('hex')}
export function sessionToken(request){const match=(request.headers.get('cookie')||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(COOKIE+'='));return match?match.slice(COOKIE.length+1):null}
export async function session(pool,request){const token=sessionToken(request);if(!token||!/^[a-f0-9]{64}$/.test(token))return null;const {rows}=await pool.query('SELECT s.user_id,s.csrf,p.username,p.display_name FROM preview_m_sessions s JOIN preview_m_profiles p ON p.user_id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>$2',[hash(token),Date.now()]);return rows[0]||null}
export const publicProfile=s=>s?{username:s.username,displayName:s.display_name}:null;
export async function authAction(pool,request,input,context){
 const action=input.action;
 if(action==='guest')input={...input,username:'guest_'+randomBytes(5).toString('hex'),password:randomBytes(32).toString('hex'),displayName:'Preview guest'};
 if(action==='logout'){const token=sessionToken(request);if(token)await pool.query('DELETE FROM preview_m_sessions WHERE token_hash=$1',[hash(token)]);return {data:{ok:true},cookie:COOKIE+'=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0'}}
 const username=typeof input.username==='string'?input.username.trim().toLowerCase():'',password=input.password;
 if(!/^[a-z][a-z0-9_]{2,23}$/.test(username)||typeof password!=='string'||password.length<12||password.length>128)throw new ApiError(400,'Use a 3–24 character username and a password of 12–128 characters.');
 const now=Date.now(),key=hash((context.ip||'unknown')+':'+Math.floor(now/600000));
 const rate=await pool.query('INSERT INTO preview_m_login_limits(key,attempts,window_end) VALUES($1,1,$2) ON CONFLICT(key) DO UPDATE SET attempts=preview_m_login_limits.attempts+1 RETURNING attempts',[key,now+600000]);
 if(rate.rows[0].attempts>20)throw new ApiError(429,'Too many sign-in attempts. Try again in 10 minutes.');
 let user;
 if(action==='signup'||action==='guest'){
  const displayName=typeof input.displayName==='string'?input.displayName.trim().slice(0,60):'';if(!displayName)throw new ApiError(400,'Enter a display name.');
  const salt=randomBytes(16).toString('hex'),password_hash=await passwordHash(password,salt),id=randomUUID();
  const client=await pool.connect();try{await client.query('BEGIN');await client.query('INSERT INTO preview_m_profiles(user_id,username,display_name,created_at) VALUES($1,$2,$3,$4)',[id,username,displayName,now]);await client.query('INSERT INTO preview_m_auth(user_id,salt,password_hash) VALUES($1,$2,$3)',[id,salt,password_hash]);await client.query('INSERT INTO preview_m_conversations(id,requester,recipient,pair_key,status,created_at,requester_read,recipient_read) VALUES($1,$2,$2,$3,$4,$5,$5,$5)',[randomUUID(),id,JSON.stringify([id,id]),'accepted',now]);await client.query('COMMIT');user={user_id:id,username,display_name:displayName}}catch(e){await client.query('ROLLBACK');if(e.code==='23505')throw new ApiError(409,'That username is already taken.');throw e}finally{client.release()}
 }else if(action==='login'){
  const {rows}=await pool.query('SELECT p.user_id,p.username,p.display_name,a.salt,a.password_hash FROM preview_m_profiles p JOIN preview_m_auth a ON p.user_id=a.user_id WHERE p.username=$1',[username]);const row=rows[0];
  const computed=await passwordHash(password,row?.salt||'00000000000000000000000000000000');
  if(!row||!timingSafeEqual(Buffer.from(computed,'hex'),Buffer.from(row.password_hash,'hex')))throw new ApiError(401,'Username or password is incorrect.');user=row;
 }else throw new ApiError(400,'Unknown account action.');
 const token=randomBytes(32).toString('hex'),csrf=randomBytes(24).toString('hex');await pool.query('INSERT INTO preview_m_sessions(token_hash,user_id,csrf,expires_at) VALUES($1,$2,$3,$4)',[hash(token),user.user_id,csrf,now+7*86400000]);
 await pool.query('DELETE FROM preview_m_sessions WHERE token_hash IN (SELECT token_hash FROM preview_m_sessions WHERE expires_at<$1 LIMIT 100)',[now]);await pool.query('DELETE FROM preview_m_login_limits WHERE key IN (SELECT key FROM preview_m_login_limits WHERE window_end<$1 LIMIT 100)',[now]);
 return {data:{profile:publicProfile(user),csrf},cookie:COOKIE+'='+token+'; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=604800'};
}
