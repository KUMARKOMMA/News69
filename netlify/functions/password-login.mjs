import { ownerPasswordSession } from './admin.mjs';

export const config = {
  rateLimit: { windowLimit: 5, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};

export default async request => {
  if (request.method !== 'POST') return new Response(null, {status:405,headers:{Allow:'POST','Cache-Control':'no-store'}});
  return ownerPasswordSession(request);
};
