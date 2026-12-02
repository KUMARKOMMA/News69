import { timingSafeEqual } from 'node:crypto';

const key = 'admin:owner-passkeys';
const urlSafe = /^[a-z0-9_-]+$/i;

function reply(data, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

function validString(value, max) {
  return typeof value === 'string' && value.length <= max && urlSafe.test(value);
}

function validCounter(value) {
  return Number.isInteger(value) && value >= 0 && value <= 0xffffffff;
}

export async function adminPasskeyStore(request, env, { versionedJSON, conditionalJSON }) {
  const secret = env.NEWS69_ADMIN_BRIDGE_SECRET || '';
  const provided = Buffer.from(request.headers.get('authorization') || '');
  const expected = Buffer.from('Bearer ' + secret);
  if (secret.length < 32 || provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    return reply({ error: 'Unauthorized' }, 401);
  }
  try {
    if (request.method === 'GET') {
      const current = await versionedJSON(key);
      return reply({ credentials: current?.data ?? [], revision: current?.etag ?? null });
    }
    if (request.method !== 'POST') return reply({ error: 'Method not allowed' }, 405);
    const input = await request.json().catch(() => null);
    const action = input?.action;
    if (!['register', 'counter', 'revoke'].includes(action)) return reply({ error: 'Invalid action' }, 400);
    const current = await versionedJSON(key);
    const credentials = current?.data ?? [];
    if (action === 'register') {
      const { id, public_key, counter } = input.credential ?? {};
      if (!validString(id, 1400) || !validString(public_key, 4000) || !validCounter(counter)) {
        return reply({ error: 'Invalid credential' }, 400);
      }
      if (credentials.some(item => item.id === id)) return reply({ error: 'Passkey already exists' }, 409);
      credentials.push({ id, public_key, counter });
    } else if (action === 'counter') {
      const credential = credentials.find(item => item.id === input.id);
      if (!credential || current.etag !== input.revision || !validCounter(input.counter) ||
          input.counter <= credential.counter) return reply({ error: 'Passkey changed' }, 409);
      credential.counter = input.counter;
    } else {
      credentials.length = 0;
    }
    await conditionalJSON(key, credentials, current?.etag);
    return reply({ ok: true });
  } catch (error) {
    return error?.status === 409 ? reply({ error: 'Passkeys changed' }, 409) :
      reply({ error: 'Passkey storage unavailable' }, 503);
  }
}
