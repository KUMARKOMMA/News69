import {triggerBackground} from './lib/background.mjs';
import {emailWorkDue} from './lib/email.mjs';
export const config={schedule:'*/5 * * * *'};
export default async request=>{
 if(process.env.NEWS69_RUNTIME_CONTEXT!=='production'||process.env.NEWS69_DELIVERY_CUTOVER_READY!=='true'||process.env.EMAIL_DELIVERY_ENABLED!=='true'&&process.env.NEWS69_PUBLISH_ENABLED!=='true')return new Response('Delivery paused in previews');
 if(process.env.NEWS69_PUBLISH_ENABLED!=='true'&&!await emailWorkDue())return new Response(null,{status:204});
 const queued=await triggerBackground(request,['deliveries']);
 return new Response(null,{status:queued?202:503});
};
