export default {
  async scheduled(event, env) {
    const slot = Math.floor(event.scheduledTime / 300000);
    const issued = Date.now();
    const message = 'news69-cron-v1:' + slot + ':' + issued;
    const key = await crypto.subtle.importKey('jwk', JSON.parse(env.SIGNING_KEY), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(message));
    const response = await fetch('https://news69.online/.netlify/functions/collection-tick', {
      method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slot, issued, signature: btoa(String.fromCharCode(...new Uint8Array(signature))) })
    });
    if (response.status !== 204) throw new Error('Collection tick returned ' + response.status);
  },
  fetch() { return new Response('Not found', { status: 404 }); }
};