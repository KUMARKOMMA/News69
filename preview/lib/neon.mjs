import pg from 'pg';
// Used only by the preview backend. Never expose the connection string to a page.
export function neonPoolOptions(value){
 if(!value)throw new Error('PreviewNeonNotConfigured');
 let url;try{url=new URL(value)}catch{throw new Error('InvalidPreviewNeonConfiguration')}
 if(!['postgres:','postgresql:'].includes(url.protocol)||!url.hostname.endsWith('.neon.tech')||!url.username||!url.password||url.pathname.length<2||url.hash)throw new Error('InvalidPreviewNeonConfiguration');
 // Require verified TLS even if a supplied URL contains weaker SSL options.
 for(const name of ['sslmode','sslcert','sslkey','sslrootcert','sslpassword','uselibpqcompat'])url.searchParams.delete(name);
 return {connectionString:url.href,ssl:{rejectUnauthorized:true},enableChannelBinding:true,max:2,idleTimeoutMillis:20000,connectionTimeoutMillis:15000,statement_timeout:12000,application_name:'news69-messenger-preview',allowExitOnIdle:true};
}
let pool;
export function getPreviewNeonPool(){
 if(!pool){const value=Netlify.env.get('NEWS69_MESSENGER_PREVIEW_NEON_URL');pool=new pg.Pool(neonPoolOptions(value));pool.on('error',e=>console.error('Preview Neon pool error:',e.code||e.name));}
 return pool;
}
