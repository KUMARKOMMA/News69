import {getPreviewNeonPool} from '../lib/neon.mjs';
import {messenger,json} from '../lib/http.mjs';
export default async(request,context)=>{
 if(!['deploy-preview','branch-deploy','dev'].includes(context.deploy?.context))return json({error:'Preview only.'},404);
 try{return await messenger(request,context,getPreviewNeonPool())}catch(e){console.error('Preview database unavailable:',e.code||e.name);return json({error:'The preview database setup is pending. Please retry after setup is complete.'},503)}
};
export const config={path:'/api/messenger',rateLimit:{windowSize:60,windowLimit:180,aggregateBy:['ip','domain'],action:'rate_limit'}};
