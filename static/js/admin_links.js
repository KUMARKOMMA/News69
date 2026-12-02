'use strict';

const byId = id => document.getElementById(id);
const storageKey = 'news69-owner-links-v1';
const workspace = byId('links-workspace');
const editor = byId('link-editor');
const deleteDialog = byId('link-delete-dialog');
const search = byId('link-search');
const filter = byId('link-filter');
const list = byId('links-list');
const fields = {
  name: byId('link-name'),
  url: byId('link-url'),
  category: byId('link-category'),
  description: byId('link-description'),
};
const categories = new Set(Array.from(fields.category.options, option => option.value));
let selectedId;
let editingId;
let pendingDeleteId;

function checkedUrl(value) {
  try {
    if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return null;
    const url = new URL(value);
    return url.username || url.password ? null : url;
  } catch {
    return null;
  }
}

function readLinks() {
  const links = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
  if (!Array.isArray(links) || links.some(link => !link || typeof link.id !== 'string' ||
    typeof link.name !== 'string' || typeof link.description !== 'string' ||
    !checkedUrl(link.url) || !categories.has(link.category))) {
    throw new Error('Saved links could not be read.');
  }
  return links;
}

function status(message) {
  byId('links-status').textContent = message;
}

function renderDetails(link) {
  byId('link-details').hidden = !link;
  byId('link-details-empty').hidden = Boolean(link);
  if (!link) return;
  byId('link-title').textContent = link.name;
  byId('link-category-label').textContent = link.category;
  byId('link-notes').textContent = link.description;
  const address = byId('link-address');
  address.textContent = link.url;
  address.href = checkedUrl(link.url).href;
  byId('open-link').href = address.href;
}

function render() {
  list.replaceChildren();
  let links;
  try {
    links = readLinks();
  } catch {
    renderDetails(null);
    byId('links-count').textContent = '';
    byId('links-empty').hidden = true;
    byId('add-link').disabled = true;
    status('Saved links are unavailable in this browser.');
    return;
  }
  byId('add-link').disabled = false;
  const query = search.value.trim().toLocaleLowerCase();
  const visible = links.filter(link => (!filter.value || link.category === filter.value) &&
    [link.name, link.url, link.description, link.category].some(value => value.toLocaleLowerCase().includes(query)));
  const selected = visible.find(link => link.id === selectedId) ?? visible[0];
  selectedId = selected?.id;

  for (const link of visible) {
    const row = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'link-select';
    button.setAttribute('aria-pressed', String(link.id === selectedId));
    const name = document.createElement('span');
    name.textContent = link.name;
    const subtitle = document.createElement('small');
    subtitle.textContent = link.category + ' · ' + checkedUrl(link.url).hostname;
    button.append(name, subtitle);
    button.addEventListener('click', () => {
      selectedId = link.id;
      for (const item of list.querySelectorAll('button')) {
        item.setAttribute('aria-pressed', String(item === button));
      }
      renderDetails(link);
      if (matchMedia('(max-width: 900px)').matches) byId('link-details-heading').focus();
    });
    row.append(button);
    list.append(row);
  }

  const total = links.length === 1 ? '1 saved link' : links.length + ' saved links';
  byId('links-count').textContent = query || filter.value ? visible.length + ' of ' + total : total;
  const empty = byId('links-empty');
  empty.hidden = visible.length > 0;
  empty.textContent = links.length ? 'No links match your filters.' : 'Add your first link to get started.';
  renderDetails(selected);
}

function selectedLink() {
  try {
    const link = readLinks().find(item => item.id === selectedId);
    if (link) return link;
  } catch {
    status('Saved links are unavailable in this browser.');
  }
  render();
}

function openEditor(link) {
  editingId = link?.id;
  byId('link-editor-heading').textContent = link ? 'Edit link' : 'Add link';
  byId('link-error').textContent = '';
  for (const [key, field] of Object.entries(fields)) {
    field.value = link?.[key] ?? (key === 'category' ? 'Website' : '');
  }
  editor.showModal();
}

byId('add-link').addEventListener('click', () => openEditor());
byId('edit-link').addEventListener('click', () => {
  const link = selectedLink();
  if (link) openEditor(link);
});
byId('cancel-link-edit').addEventListener('click', () => editor.close());
byId('link-form').addEventListener('submit', event => {
  event.preventDefault();
  const name = fields.name.value.trim();
  const url = checkedUrl(fields.url.value.trim());
  const error = byId('link-error');
  if (!name || !url) {
    error.textContent = name ? 'Enter a full HTTP or HTTPS URL without a username or password.' : 'Enter a link name.';
    (name ? fields.url : fields.name).focus();
    return;
  }
  try {
    const links = readLinks();
    const index = links.findIndex(link => link.id === editingId);
    if (editingId && index < 0) {
      error.textContent = 'This link was removed in another tab.';
      return;
    }
    const link = {
      id: editingId ?? crypto.randomUUID(),
      name,
      url: url.href,
      category: fields.category.value,
      description: fields.description.value.trim(),
    };
    if (index < 0) links.unshift(link);
    else links[index] = link;
    localStorage.setItem(storageKey, JSON.stringify(links));
    selectedId = link.id;
  } catch {
    error.textContent = 'This browser could not save the link.';
    return;
  }
  search.value = '';
  filter.value = '';
  editor.close();
  status(editingId ? 'Link updated in this browser.' : 'Link saved in this browser.');
  render();
  list.querySelector('[aria-pressed="true"]')?.focus();
});

byId('copy-link').addEventListener('click', async () => {
  const link = selectedLink();
  if (!link) return;
  try {
    await navigator.clipboard.writeText(link.url);
    status('URL copied.');
  } catch {
    const range = document.createRange();
    range.selectNodeContents(byId('link-address'));
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    status('URL selected. Use your browser’s Copy command.');
  }
});

byId('delete-link').addEventListener('click', () => {
  const link = selectedLink();
  if (!link) return;
  pendingDeleteId = link.id;
  byId('link-delete-message').textContent = 'Remove “' + link.name + '” from this browser?';
  deleteDialog.showModal();
});
byId('cancel-link-delete').addEventListener('click', () => deleteDialog.close());
byId('confirm-link-delete').addEventListener('click', () => {
  try {
    const links = readLinks().filter(link => link.id !== pendingDeleteId);
    localStorage.setItem(storageKey, JSON.stringify(links));
  } catch {
    byId('link-delete-message').textContent = 'This browser could not delete the link. You can retry or cancel.';
    return;
  }
  deleteDialog.close();
  status('Link deleted.');
  render();
  (list.querySelector('[aria-pressed="true"]') ?? byId('add-link')).focus();
});

search.addEventListener('input', render);
filter.addEventListener('change', render);
window.addEventListener('storage', event => {
  if (event.key === storageKey || event.key === null) render();
});
window.addEventListener('pagehide', () => { workspace.hidden = true; });
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
const expiresAt = Number(workspace.dataset.sessionExpires) * 1000;
const remaining = expiresAt - Date.now();
function leaveExpiredSession() {
  workspace.hidden = true;
  location.replace(byId('links-back').href);
}
if (remaining <= 0) leaveExpiredSession();
else {
  window.setTimeout(leaveExpiredSession, remaining);
  render();
}
