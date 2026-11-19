import {getDatabase} from '@netlify/database';
import {messenger,json} from '../lib/http.mjs';
export default async(request,context)=>{
 if(!['deploy-preview','branch-deploy','dev'].includes(context.deploy?.context))return json({error:'Preview only.'},404);
 try{return await messenger(request,context,getDatabase().pool)}catch(e){console.error('Preview database unavailable:',e.name);return json({error:'The preview database is not ready yet. Please retry shortly.'},503)}
};
export const config={path:'/api/messenger',rateLimit:{windowSize:60,windowLimit:180,aggregateBy:['ip','domain'],action:'rate_limit'}};
