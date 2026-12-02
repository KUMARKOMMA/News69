const assert = require('node:assert/strict');
const test = require('node:test');

test('passkey storage is bridge-only and checks credential revisions', async () => {
  const { adminPasskeyStore } = await import('../../cloudflare/admin-passkeys.mjs');
  const env = { NEWS69_ADMIN_BRIDGE_SECRET: 'test-secret-'.repeat(4) };
  let revision = 0;
  let value;
  const storage = {
    versionedJSON: async key => {
      assert.equal(key, 'admin:owner-passkeys');
      return value && { data: structuredClone(value), etag: String(revision) };
    },
    conditionalJSON: async (key, data, etag) => {
      assert.equal(key, 'admin:owner-passkeys');
      assert.equal(etag, value ? String(revision) : undefined);
      value = structuredClone(data);
      revision++;
    },
  };
  const send = (body, authorized = true) => adminPasskeyStore(new Request('https://example.com/admin/api/passkey-store', {
    method: body ? 'POST' : 'GET',
    headers: authorized ? { Authorization: 'Bearer ' + env.NEWS69_ADMIN_BRIDGE_SECRET } : {},
    body: body ? JSON.stringify(body) : undefined,
  }), env, storage);
  assert.equal((await send(null, false)).status, 401);
  assert.deepEqual((await (await send()).json()).credentials, []);
  const credential = { id: 'fake-id', public_key: 'fake-public-key', counter: 0 };
  assert.equal((await send({ action: 'register', credential })).status, 200);
  assert.equal((await send({ action: 'register', credential })).status, 409);
  assert.equal((await send({ action: 'counter', id: credential.id, counter: 2, revision: 'stale' })).status, 409);
  assert.equal((await send({ action: 'counter', id: credential.id, counter: 2, revision: '1' })).status, 200);
  assert.equal((await (await send()).json()).credentials[0].counter, 2);
  assert.equal((await send({ action: 'revoke' })).status, 200);
  assert.deepEqual((await (await send()).json()).credentials, []);
});
