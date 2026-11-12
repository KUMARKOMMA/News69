import pg from 'pg';
import {X509Certificate} from 'node:crypto';
import {readJSON,writeJSON} from './store.mjs';
import {importMigration} from './migration.mjs';
const {Client}=pg;
const CACHE_KEYS=['news69:control:v1','public-channel:news69k:v1','news69:moderation:rules:v1','news69:telegram:retention:v1','news69:telegram:source:v1','news69:rss-publishing:v1'];
const TABLES=['market_cache','news69_news_history',...['config','subscribers','tokens','messages','quota','slot_editions','editions','events','attempts'].map(n=>'news69_email_'+n)];
const DEFAULT_RULES={photo:true,video:false,document:false,forwarded:false,links:false,words:false,duplicate:true,review:false};
export function legacyTLS(certificate=process.env.NEWS69_LEGACY_DATABASE_CA){
 const ssl={rejectUnauthorized:true};
 if(certificate){
  if(typeof certificate!=='string'||certificate.length>32768)throw Error('Invalid legacy database CA certificate');
  const pem=certificate.replace(/\\n/g,'\n').trim();
  if(!/^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----$/.test(pem))throw Error('A PEM database CA certificate is required');
  const cert=new X509Certificate(pem);
  if(!cert.ca)throw Error('The legacy database certificate must be a certificate authority');
  ssl.ca=pem;
 }
 return ssl;
}
export async function readLegacyRows(client){
 await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
 try{
  const available=new Set((await client.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name=ANY($1::text[])",[TABLES])).rows.map(r=>r.table_name));
  if(!available.has('market_cache')||!available.has('news69_news_history'))throw Error('Expected News69 source tables are missing');
  async function rows(name,limit,where='',values=[]){
   if(!TABLES.includes(name))throw Error('Unsupported migration table');if(!available.has(name))return [];
   const result=await client.query(`SELECT * FROM public.${name}${where?' WHERE '+where:''} LIMIT $${values.length+1}`,[...values,limit+1]);
   if(result.rows.length>limit)throw Error('Legacy export exceeds supported size; no source rows changed');return result.rows;
  }
  const cache=Object.fromEntries((await rows('market_cache',CACHE_KEYS.length,'key=ANY($1::text[])',[CACHE_KEYS])).map(r=>[r.key,JSON.parse(r.payload)]));
  const cutoff=new Date(Date.now()-8*86400000).toISOString(),old=new Date(Date.now()-180*86400000).toISOString();
  const history=await rows('news69_news_history',30000,'collected_at >= $1',[cutoff]);
  const email={};
  for(const [name,limit]of [['config',1],['subscribers',5000],['tokens',50000],['messages',60000],['quota',1000],['slot_editions',1000],['editions',1000],['events',200000],['attempts',5000]])email[name]=await rows('news69_email_'+name,limit,name==='messages'?'created_at >= $1':name==='quota'?'reserved_at >= $1':name==='events'?'at >= $1':name==='attempts'?'at >= $1':'',name==='messages'?[old]:name==='quota'?[new Date(Date.now()-86400000).toISOString()]:name==='events'?[old]:name==='attempts'?[new Date(Date.now()-3600000).toISOString()]:[]);
  const settings=email.config.length?JSON.parse(email.config[0].payload):{enabled:false,send_time:'20:00',timezone:'Asia/Kolkata',revision:0};
  const feed=cache['public-channel:news69k:v1']||{},rules=cache['news69:moderation:rules:v1']||{},source=cache['news69:telegram:source:v1']||{channel:'news69k',revision:0};
  const result={format:'news69-migration-v2',exported_at:new Date().toISOString(),site_state:cache['news69:control:v1']||null,history,
   telegram:{feed:{...feed,channel:source.channel,channel_url:'https://t.me/'+source.channel,items:feed.items||[]},source,moderation:{rules:{...DEFAULT_RULES,...rules.rules},words:rules.words||'guaranteed profit, join vip',revision:rules.revision||0,default_expiry_minutes:cache['news69:telegram:retention:v1']?.minutes||30,pending:feed.pending||[],log:[...(feed.moderation_log||[])].reverse()}},
   publishing:cache['news69:rss-publishing:v1']||{},email:{settings,subscribers:email.subscribers,tokens:email.tokens,messages:email.messages,quota:email.quota,editions:[...email.slot_editions,...email.editions],events:email.events,attempts:email.attempts}};
  await client.query('COMMIT');return result;
 }catch(e){try{await client.query('ROLLBACK');}catch{}throw e;}
}
export async function importLegacyDatabase(){
 const complete=await readJSON('migration:legacy-import-complete',null);if(complete)return {ok:true,...complete};
 if(process.env.NEWS69_DELIVERY_CUTOVER_READY==='true')throw Error('Pause delivery before migrating data');
 const raw=process.env.NEWS69_LEGACY_DATABASE_URL;if(!raw)throw Error('The temporary legacy database connection is not configured');
 const url=new URL(raw);if(!['postgres:','postgresql:'].includes(url.protocol)||!url.hostname)throw Error('A PostgreSQL legacy connection is required; use a private file export for SQLite');
 // Use explicit connection fields so URL TLS aliases cannot weaken verification.
 const client=new Client({host:url.hostname,port:Number(url.port||5432),user:decodeURIComponent(url.username),password:decodeURIComponent(url.password),database:decodeURIComponent(url.pathname.slice(1))||"postgres",ssl:legacyTLS(),connectionTimeoutMillis:8000,query_timeout:15000,statement_timeout:10000,application_name:'news69-readonly-migration'});
 await writeJSON('migration:attempt',{status:'reading',source:'legacy-database',started_at:new Date().toISOString()});
 try{await client.connect();const bundle=await readLegacyRows(client);return await importMigration(bundle);}
 catch(e){
  // Persist only a bounded error code; driver messages can contain private hosts.
  const code=/^[A-Z0-9_]{3,64}$/.test(String(e?.code||''))?String(e.code):'UNCLASSIFIED';
  await writeJSON('migration:attempt',{status:'failed',source:'legacy-database',diagnostic_code:code,error:'The legacy database could not be read or imported. Source records were not changed. Check availability or use a private export.',at:new Date().toISOString()});throw Error('Legacy database migration unavailable; source records unchanged');}
 finally{await client.end().catch(()=>{});}
}
