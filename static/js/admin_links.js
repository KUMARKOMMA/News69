export function createLinksController(requestLinks) {
  const byId = id => document.getElementById(id);
  const storageKey = 'news69-owner-links-v1';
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
  let editingLink;
  let newLinkId;
  let pendingDelete;
  let links = [];
  let ready = false;
  let working = false;
  let generation = 0;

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
    byId('link-details-empty').hidden = !ready || Boolean(link);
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
    byId('add-link').disabled = !ready || working;
    byId('import-links').disabled = working;
    byId('retry-links').disabled = working;
    byId('edit-link').disabled = working;
    byId('delete-link').disabled = working;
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
    empty.hidden = !ready || visible.length > 0;
    empty.textContent = links.length ? 'No links match your filters.' : 'Add your first link to get started.';
    renderDetails(selected);
  }

  function selectedLink() {
    return links.find(link => link.id === selectedId);
  }

  function openEditor(link) {
    editingLink = link;
    newLinkId = link ? undefined : crypto.randomUUID();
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
  byId('link-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (working) return;
    const name = fields.name.value.trim();
    const url = checkedUrl(fields.url.value.trim());
    const error = byId('link-error');
    if (!name || !url) {
      error.textContent = name ? 'Enter a full HTTP or HTTPS URL without a username or password.' : 'Enter a link name.';
      (name ? fields.url : fields.name).focus();
      return;
    }
    const previous = editingLink;
    const action = previous ? 'edit' : 'add';
    const link = { name, url: url.href, category: fields.category.value, description: fields.description.value.trim() };
    const save = byId('save-link');
    save.disabled = true;
    try {
      const result = await change({ action, link, id: previous?.id ?? newLinkId, revision: previous?.revision });
      if (!result) return;
      if (previous) links = links.map(item => item.id === previous.id ? result.link : item);
      else links.unshift(result.link);
      selectedId = result.link.id;
      search.value = '';
      filter.value = '';
      editor.close();
      status(previous ? 'Link updated.' : 'Link saved.');
      render();
      list.querySelector('[aria-pressed="true"]')?.focus();
    } catch (err) {
      error.textContent = err.message;
    } finally {
      save.disabled = false;
    }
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
    pendingDelete = link;
    byId('link-delete-message').textContent = 'Remove “' + link.name + '” from your saved links?';
    deleteDialog.showModal();
  });
  byId('cancel-link-delete').addEventListener('click', () => deleteDialog.close());
  byId('confirm-link-delete').addEventListener('click', async () => {
    if (working || !pendingDelete) return;
    const { id, revision } = pendingDelete;
    const confirm = byId('confirm-link-delete');
    confirm.disabled = true;
    try {
      const result = await change({ action: 'delete', id, revision });
      if (!result) return;
      links = links.filter(link => link.id !== id);
      deleteDialog.close();
      status('Link deleted.');
      render();
      (list.querySelector('[aria-pressed="true"]') ?? byId('add-link')).focus();
    } catch (err) {
      byId('link-delete-message').textContent = err.message;
    } finally {
      confirm.disabled = false;
    }
  });

  function showImport() {
    try {
      byId('import-links').hidden = !readLinks().length;
    } catch {
      byId('import-links').hidden = true;
    }
  }

  async function importLinks() {
    if (working || !window.confirm('Move this browser’s saved links into your shared admin list?')) return;
    try {
      const legacy = readLinks();
      if (!legacy.length) {
        showImport();
        return;
      }
      const encoder = new TextEncoder();
      const batches = [];
      let batch = [];
      let bytes = 0;
      for (const item of legacy) {
        const size = encoder.encode(JSON.stringify(item)).length + 1;
        if (bytes + size > 130_000) {
          batches.push(batch);
          batch = [];
          bytes = 0;
        }
        batch.push(item);
        bytes += size;
      }
      if (batch.length) batches.push(batch);

      let imported = 0;
      for (const items of batches) {
        const result = await change({ action: 'import', links: items });
        if (!result) return;
        links = result.links;
        imported += result.imported;
        render();
      }
      try {
        if (JSON.stringify(readLinks()) === JSON.stringify(legacy)) localStorage.removeItem(storageKey);
      } catch {}
      status(imported ? 'Browser links moved to your shared list.' : 'These browser links were already in your shared list.');
      showImport();
    } catch (err) {
      status(err.message + ' Your original browser links are still available.');
    }
  }

  async function change(payload) {
    const requestGeneration = generation;
    working = true;
    render();
    try {
      const result = await requestLinks('links', { method: 'POST', body: JSON.stringify(payload) });
      return requestGeneration === generation ? result : null;
    } catch (error) {
      if (requestGeneration === generation) {
        byId('retry-links').hidden = false;
        throw error;
      }
      return null;
    } finally {
      if (requestGeneration === generation) {
        working = false;
        render();
      }
    }
  }

  async function load() {
    if (working) return;
    const requestGeneration = ++generation;
    working = true;
    status('Loading saved links…');
    render();
    try {
      links = await requestLinks('links').then(result =>
        requestGeneration === generation ? result.links : links);
      if (requestGeneration !== generation) return;
      ready = true;
      byId('retry-links').hidden = true;
      status('Saved links are shared across your devices.');
      showImport();
    } catch (error) {
      if (requestGeneration !== generation) return;
      status(error.message);
      byId('retry-links').hidden = false;
    } finally {
      if (requestGeneration === generation) {
        working = false;
        render();
      }
    }
  }

  function clear() {
    generation++;
    links = [];
    ready = false;
    working = false;
    selectedId = editingLink = newLinkId = pendingDelete = undefined;
    for (const field of Object.values(fields)) field.value = '';
    for (const dialog of [editor, deleteDialog]) if (dialog.open) dialog.close();
    for (const id of ['link-title', 'link-category-label', 'link-notes', 'link-address',
      'link-delete-message', 'link-error']) byId(id).textContent = '';
    for (const id of ['link-address', 'open-link']) byId(id).removeAttribute('href');
    byId('import-links').hidden = byId('retry-links').hidden = true;
    status('Loading saved links…');
    render();
  }

  search.addEventListener('input', render);
  filter.addEventListener('change', render);
  byId('import-links').addEventListener('click', importLinks);
  byId('retry-links').addEventListener('click', load);
  return { load, clear };
}
