// Read public production data without forwarding credentials or allowing write APIs.
export default async(request)=>{
 const u=new URL(request.url),path=u.pathname;
 if(request.method!=='GET'&&! (request.method==='HEAD'))return new Response('Writes are disabled in this preview.',{status:405,headers:{'Cache-Control':'no-store'}});
 if(!/^\/api\/(?:site|news(?:\/(?:history|version|[A-Za-z0-9_-]{1,100}\/summary))?|quotes|market-data\/version|events|weekly|telegram|summary|health)$/.test(path))return new Response('This API is disabled in the preview.',{status:404});
 try{const target=new URL(path,'https://news69.online');for(const [key,value]of u.searchParams){if(!['force','refresh','token','key','secret'].includes(key.toLowerCase()))target.searchParams.append(key,value)}const headers={Accept:'application/json'};for(const key of ['if-none-match','if-modified-since'])if(request.headers.has(key))headers[key]=request.headers.get(key);const r=await fetch(target,{headers,method:request.method,signal:AbortSignal.timeout(25000),redirect:'error'});const h={'Cache-Control':'no-store','Content-Type':r.headers.get('content-type')||'application/json','X-Robots-Tag':'noindex'};for(const key of ['etag','last-modified','retry-after'])if(r.headers.has(key))h[key]=r.headers.get(key);return new Response(r.status===304||request.method==='HEAD'?null:r.body,{status:r.status,headers:h})}catch{return Response.json({error:'Live data is temporarily unavailable. Please retry.'},{status:503})}
};
export const config={path:'/api/*'};
