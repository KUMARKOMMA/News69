import {emailPublic} from './lib/email.mjs';
import {jsonResponse} from './lib/store.mjs';
export const config={rateLimit:{windowLimit:30,windowSize:60,aggregateBy:['ip','domain']}};
export default async (request,context)=>{
 const path=new URL(request.url).pathname.replace(/^\/\.netlify\/functions\/email-public\/?/,'email/').replace(/^\/api\//,'');
 try{return await emailPublic(request,path,context);}catch(e){return jsonResponse({error:{message:e.status&&e.status<500?e.message:'Email signup is temporarily unavailable'}},e.status||503);}
};
