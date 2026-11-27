import { createPublicKey, verify } from 'node:crypto';
import { mutateJSON } from './lib/atomic.mjs';
import refresh from './lib/cron/news-refresh.mjs';
import telegram from './lib/cron/telegram-import-schedule.mjs';
import deliveries from './lib/cron/delivery-schedule.mjs';

const key = createPublicKey({ format: 'jwk', key: {"kty":"EC","key_ops":["verify"],"ext":true,"crv":"P-256","x":"a3dLw3E7bWaqqAetJgMYe72JH4JsAAZ2KBmQxDh-NY4","y":"N9Ru3pHr7DN7Y_Xa7IaXvXUtqnGRWqEb-95-PALGKKo"} });
const tasks = { refresh, telegram, deliveries };
export default async request => {
  if (request.method !== 'POST') return new Response(null, {status:405});
  if (new URL(request.url).hostname !== 'news69.online') return new Response(null, {status:403});
  const { slot, issued, signature } = (await request.json().catch(() => null)) || {};
  const now = Date.now();
  if (!Number.isSafeInteger(issued) || !Number.isSafeInteger(slot) ||
      Math.abs(now-issued)>120000 || slot>Math.floor(now/300000) || slot<Math.floor(now/300000)-1 ||
      typeof signature !== 'string' || signature.length!==88 ||
      !verify('sha256', Buffer.from('news69-cron-v1:'+slot+':'+issued), { key, dsaEncoding:'ieee-p1363' }, Buffer.from(signature,'base64'))) {
    return new Response(null, {status:403});
  }
  const results = await Promise.allSettled(Object.entries(tasks).map(async ([name, execute]) => {
    const claimed = await mutateJSON('cron:cloudflare:'+name, {}, state => {
      if (state.slot >= slot) return false;
      state.slot = slot;
      state.status = 'running';
      return true;
    });
    if (!claimed) return;
    let status = 'failed';
    try {
      const response = await execute(request);
      if (response && !response.ok) throw new Error('Job dispatch failed');
      status = 'ok';
    } finally {
      await mutateJSON('cron:cloudflare:'+name, {}, state => {
        if (state.slot === slot) Object.assign(state,{status,finished_at:new Date().toISOString()});
      });
    }
  }));
  return new Response(null, { status:results.some(r=>r.status==='rejected') ? 503 : 204 });
};
