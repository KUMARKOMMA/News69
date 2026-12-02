import { randomUUID, timingSafeEqual } from 'node:crypto';

const key = 'admin:private-links';
const categories = new Set(['Website', 'Tool', 'Repository', 'Other']);
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const legacyId = /^(?:[0-9]{13}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i;

function reply(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' } });
}

function failure(message, status) {
  return reply({ error: { message } }, status);
}

function checkedLink(raw) {
  if (!raw || typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 80 ||
      typeof raw.description !== 'string' || raw.description.length > 300 ||
      typeof raw.url !== 'string' || raw.url.length > 2048 || !/^https?:\/\//i.test(raw.url) ||
      !categories.has(raw.category)) return null;
  try {
    const url = new URL(raw.url);
    if (url.username || url.password || url.href.length > 2048) return null;
    return { name: raw.name.trim(), url: url.href, category: raw.category, description: raw.description.trim() };
  } catch {
    return null;
  }
}

export async function adminLinks(request, env, { versionedJSON, conditionalJSON }) {
  const secret = env.NEWS69_ADMIN_BRIDGE_SECRET || '';
  const token = Buffer.from(request.headers.get('authorization') || '');
  const expected = Buffer.from('Bearer ' + secret);
  if (secret.length < 32 || token.length !== expected.length || !timingSafeEqual(token, expected)) {
    return failure('Unauthorized', 401);
  }
  try {
    if (request.method === 'GET') {
      return reply({ links: (await versionedJSON(key))?.data ?? [] });
    }
    if (request.method !== 'POST') return failure('Method not allowed', 405);
    const input = await request.json().catch(() => null);
    const action = input?.action;
    if (!['add', 'edit', 'delete', 'import'].includes(action)) return failure('Invalid link action.', 400);
    const valid = ['add', 'edit'].includes(action) ? checkedLink(input.link) : null;
    if (['add', 'edit'].includes(action) && !valid) return failure('Enter a valid name, category and website URL.', 400);
    if (action !== 'import' && (!uuid.test(input.id) || (action !== 'add' && !uuid.test(input.revision)))) {
      return failure('Invalid link revision.', 400);
    }
    if (action === 'import' && (!Array.isArray(input.links) || input.links.some(link =>
      !checkedLink(link) || !legacyId.test(link.id)))) return failure('Browser links could not be imported.', 400);

    const current = await versionedJSON(key);
    const links = current?.data ?? [];
    let output;
    if (action === 'add') {
      const existing = links.find(link => link.id === input.id);
      if (existing) return reply({ link: existing });
      const link = { ...valid, id: input.id, revision: randomUUID() };
      links.unshift(link);
      output = { link };
    } else if (action === 'import') {
      const ids = new Set(links.map(link => link.importedFrom).filter(Boolean));
      const imported = [];
      for (const item of input.links) {
        if (ids.has(item.id)) continue;
        ids.add(item.id);
        imported.push({ ...checkedLink(item), id: randomUUID(), revision: randomUUID(), importedFrom: item.id });
      }
      if (!imported.length) return reply({ links, imported: 0 });
      links.unshift(...imported);
      output = { links, imported: imported.length };
    } else {
      const index = links.findIndex(link => link.id === input.id);
      if (index < 0 && action === 'delete') return reply({ deleted: input.id });
      if (links[index]?.revision !== input.revision) {
        if (action === 'edit' && index >= 0 && Object.entries(valid).every(([field, value]) => links[index][field] === value)) {
          return reply({ link: links[index] });
        }
        return failure('This link changed on another device. Reload links and try again.', 409);
      }
      if (action === 'edit') {
        const link = { ...links[index], ...valid, revision: randomUUID() };
        links[index] = link;
        output = { link };
      } else {
        links.splice(index, 1);
        output = { deleted: input.id };
      }
    }
    if (Buffer.byteLength(JSON.stringify(links)) > 1_900_000) return failure('The links directory has reached its storage limit.', 413);
    await conditionalJSON(key, links, current?.etag);
    return reply(output);
  } catch (error) {
    if (error?.status === 409) return failure('Links changed on another device. Reload links and try again.', 409);
    return failure('The links store is temporarily unavailable. Try again shortly.', 503);
  }
}
