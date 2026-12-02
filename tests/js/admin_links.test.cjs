const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const test = require('node:test');

test('shared links require the bridge token and handle retries and stale edits', async () => {
  const { adminLinks } = await import('../../cloudflare/admin-links.mjs');
  const env = { NEWS69_ADMIN_BRIDGE_SECRET: 'a'.repeat(40) };
  let data;
  let writes = 0;
  let reads = 0;
  const store = {
    async versionedJSON() {
      reads++;
      return data ? { data: structuredClone(data), etag: String(writes) } : null;
    },
    async conditionalJSON(key, value, version) {
      assert.equal(key, 'admin:private-links');
      assert.equal(version, data ? String(writes) : undefined);
      data = structuredClone(value);
      writes++;
    },
  };
  const call = (body, auth = true) => adminLinks(new Request('https://example.com/admin/api/links', {
    method: body ? 'POST' : 'GET',
    headers: auth ? { Authorization: 'Bearer ' + env.NEWS69_ADMIN_BRIDGE_SECRET } : {},
    body: body ? JSON.stringify(body) : undefined,
  }), env, store);
  assert.equal((await call(null, false)).status, 401);
  assert.equal(reads, 0);
  const id = randomUUID();
  const link = { name: 'Example', category: 'Website', url: 'https://example.com/', description: '' };
  const add = { action: 'add', id, link };
  assert.equal((await call({ ...add, link: { ...link, url: 'javascript:alert(1)' } })).status, 400);
  const original = (await (await call(add)).json()).link;
  assert.equal((await (await call(add)).json()).link.id, id);
  const edit = { action: 'edit', id, revision: original.revision, link: { ...link, name: 'Updated' } };
  const updated = (await (await call(edit)).json()).link;
  assert.notEqual(updated.revision, original.revision);
  assert.equal((await call({ ...edit, link: { ...link, name: 'Stale edit' } })).status, 409);
  const imported = { action: 'import', links: [{ ...link, id: randomUUID() }] };
  assert.equal((await (await call(imported)).json()).imported, 1);
  assert.equal((await (await call(imported)).json()).imported, 0);
  const remove = { action: 'delete', id, revision: updated.revision };
  assert.equal((await call(remove)).status, 200);
  assert.equal((await call(remove)).status, 200);
  const listed = await call();
  assert.equal(listed.headers.get('cache-control'), 'no-store');
  assert.equal((await listed.json()).links.length, 1);
  assert.equal(writes, 4);
});
