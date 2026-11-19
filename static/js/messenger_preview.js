/* The Messenger tab only exists in the isolated Netlify preview. */
(() => {
  'use strict';

  const panel = document.getElementById('panel-messenger');
  const tab = document.getElementById('tab-messenger');
  if (!panel || !tab) return;

  const narrow = matchMedia('(max-width: 700px)');
  const calendar = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric',
  });
  const clock = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit',
  });

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function button(label, handler, className = 'cm-button') {
    const node = el('button', className, label);
    node.type = 'button';
    node.addEventListener('click', handler);
    return node;
  }

  function icon(name) {
    const node = el('span', 'cm-icon cm-icon-' + name);
    node.setAttribute('aria-hidden', 'true');
    return node;
  }

  function avatar(person, self = false) {
    const node = el('span', 'cm-avatar' + (self ? ' cm-avatar-notes' : ''));
    node.setAttribute('aria-hidden', 'true');
    if (self) node.append(icon('bookmark'));
    else {
      const words = (person.displayName || person.username).trim().split(/\s+/u);
      node.textContent = Array.from(words[0])[0] +
        (words.length > 1 ? Array.from(words[words.length - 1])[0] : '');
    }
    return node;
  }

  const shell = el('section', 'n69-chat');
  shell.setAttribute('aria-label', 'News69 Messenger');
  const heading = el('header', 'cm-heading');
  const wordmark = el('div', 'cm-wordmark');
  const brandIcon = el('span', 'cm-brand-icon');
  brandIcon.append(icon('chat'));
  wordmark.append(brandIcon, el('h1', '', 'Messenger'));
  const info = el('details', 'cm-info');
  const infoToggle = el('summary', '', 'Chat info');
  infoToggle.prepend(icon('info'));
  const infoText = el('div', 'cm-popover');
  infoText.append(el('strong', '', 'About these chats'),
    el('p', '', 'Messages are available for 30 days. Open conversations check for updates every 15 seconds.'),
    el('p', '', 'Messages are stored on the server without end-to-end encryption.'));
  info.append(infoToggle, infoText);
  heading.append(wordmark, info);
  const alert = el('div', 'cm-error');
  alert.setAttribute('role', 'alert');
  const status = el('div', 'cm-status');
  status.setAttribute('role', 'status');
  const body = el('div', 'cm-body');
  shell.append(heading, alert, status, body);
  panel.append(shell);

  let profile = null;
  let csrf = '';
  let chats = [];
  let active = '';
  let messages = [];
  let hasMore = false;
  let lastSeen = new Map();
  let queuedStory = null;
  let view = '';
  let mode = 'login';
  let generation = 0;
  let booted = false;
  let busy = false;
  let polling = false;
  let refreshPending = false;
  let lastTag = '';
  let contacts, thread, list;
  let mobileThread = false;
  let loadedThread = false;
  let noticeTimer;
  const drafts = new Map();

  function say(text) {
    clearTimeout(noticeTimer);
    status.textContent = text;
    noticeTimer = setTimeout(() => { status.textContent = ''; }, 5000);
  }

  function showError(error) {
    alert.textContent = error.message || 'Something went wrong. Please try again.';
  }

  function resetSession() {
    profile = null;
    csrf = '';
    booted = false;
    chats = [];
    active = '';
    messages = [];
    lastTag = '';
    hasMore = false;
    lastSeen.clear();
    drafts.clear();
    mobileThread = false;
    loadedThread = false;
    updateBadge();
  }

  async function api(action, data, params = {}) {
    const headers = {};
    const writing = data !== undefined;
    let path = '/api/messenger';
    if (writing) {
      headers['Content-Type'] = 'application/json';
      if (csrf) headers['X-CSRF-Token'] = csrf;
    } else {
      path += '?' + new URLSearchParams({ action, ...params });
      if (action === 'state' && lastTag) headers['If-None-Match'] = lastTag;
    }
    const response = await fetch(path, {
      method: writing ? 'POST' : 'GET', headers, cache: 'no-store',
      body: writing ? JSON.stringify({ action, ...data }) : undefined,
      signal: AbortSignal.timeout(25000),
    });
    if (response.status === 304) return null;
    let result;
    try { result = await response.json(); }
    catch { throw new Error('Messenger is unavailable. Please try again.'); }
    if (!response.ok) {
      if (response.status === 401 && profile) {
        generation++;
        resetSession();
        renderAuth();
      }
      throw new Error(result.error || 'The request failed. Please try again.');
    }
    if (action === 'state') return { ...result, tag: response.headers.get('ETag') || '' };
    return result;
  }

  async function task(fn) {
    if (busy) return;
    busy = true;
    alert.textContent = '';
    shell.setAttribute('aria-busy', 'true');
    try { await fn(); }
    catch (error) { showError(error); }
    finally { busy = false; shell.removeAttribute('aria-busy'); }
  }

  function setView(next) {
    view = next;
    list = null;
    contacts = null;
    thread = null;
    body.dataset.view = next;
    body.replaceChildren();
    info.open = false;
  }

  function updateBadge() {
    const unread = chats.reduce((count, chat) => count + Number(chat.unread || 0) +
      Number(chat.status === 'pending' && chat.incoming), 0);
    const label = 'Messenger' + (unread ? ' (' + unread + ')' : '');
    if (tab.textContent !== label) tab.textContent = label;
  }

  async function loadInbox() {
    const result = await api('conversations');
    chats = result.conversations;
    if (!chats.some(chat => chat.id === active)) active = chats.find(chat => chat.self)?.id || '';
    updateBadge();
  }

  function enterInbox() {
    if (queuedStory) return renderShare();
    renderInbox();
    void refresh();
  }

  async function showMessenger() {
    const entry = ++generation;
    alert.textContent = '';
    try {
      if (!booted) {
        setView('loading');
        body.append(el('p', 'cm-wait', 'Opening Messenger…'));
        const result = await api('bootstrap');
        if (entry !== generation) return;
        profile = result.profile;
        csrf = result.csrf || '';
        booted = true;
      }
      if (!profile) return renderAuth();
      await loadInbox();
      if (entry === generation) enterInbox();
    } catch (error) {
      if (entry !== generation) return;
      setView('loading');
      showError(error);
      body.append(button('Retry', () => void showMessenger()));
    }
  }

  function openTab() {
    if (panel.hidden) tab.click();
    tab.focus({ preventScroll: true });
    tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  let showing = !panel.hidden;
  new MutationObserver(() => {
    const visible = !panel.hidden;
    if (visible === showing) return;
    showing = visible;
    if (visible) {
      if (!location.hash) history.replaceState(history.state, '', '#messenger');
      void showMessenger();
    } else {
      generation++;
      alert.textContent = status.textContent = '';
      if (location.hash === '#messenger') history.replaceState(history.state, '', location.pathname + location.search);
    }
  }).observe(panel, { attributes: true, attributeFilter: ['hidden'] });

  function openHash() { if (location.hash === '#messenger') openTab(); }
  window.addEventListener('hashchange', openHash);
  document.addEventListener('news69:dashboard-tabs-ready', openHash, { once: true });

  function makeField(form, label, options) {
    const wrap = el('label', 'cm-field');
    const input = el('input');
    Object.assign(input, options, { required: true });
    wrap.append(el('span', '', label), input);
    form.append(wrap);
    return input;
  }

  function submitButton(label) {
    const node = el('button', 'cm-button cm-primary', label);
    node.type = 'submit';
    return node;
  }

  function requestForm(form, handler) {
    form.addEventListener('submit', event => {
      event.preventDefault();
      void task(handler);
    });
  }

  function previewArt() {
    const art = el('div', 'cm-paper-art');
    art.setAttribute('aria-hidden', 'true');
    const sheet = el('span', 'cm-paper');
    sheet.append(el('b', '', '69'), el('i'), el('i'), el('i'));
    const memo = el('span', 'cm-paper-tab');
    memo.append(icon('bookmark'));
    art.append(sheet, memo);
    return art;
  }

  async function signedIn(result) {
    resetSession();
    profile = result.profile;
    csrf = result.csrf;
    booted = true;
    try { await loadInbox(); }
    catch (error) {
      setView('loading');
      body.append(button('Retry', () => void showMessenger()));
      throw error;
    }
    enterInbox();
  }

  function renderAuth() {
    setView('auth');
    const guest = el('section', 'cm-guest');
    guest.append(queuedStory ? storyLink(queuedStory.article) : previewArt());
    const intro = el('div', 'cm-guest-content');
    intro.append(el('h2', '', queuedStory ? 'Share this story' : 'Try Messenger'),
      el('p', '', 'Share a headline in a private chat, or save it to Notes to self.'),
      button('Continue as a guest', () => void task(async () => signedIn(await api('guest', {}))), 'cm-button cm-guest-button'),
      el('small', '', 'Guest access lasts up to 7 days in this browser and ends at sign-out.'));
    guest.append(intro);

    const area = el('section', 'cm-auth-pane');
    const form = el('form', 'cm-auth-form');
    const creating = mode === 'signup';
    form.append(el('h2', '', creating ? 'Create an account' : 'Sign in'),
      el('p', 'cm-sub', creating ? 'Choose a username so people can find you.' : 'Use your Messenger preview account.'));
    let display;
    if (creating) display = makeField(form, 'Display name', { maxLength: 60, autocomplete: 'nickname' });
    const username = makeField(form, 'Username', {
      minLength: 3, maxLength: 24, pattern: '[A-Za-z][A-Za-z0-9_]{2,23}', autocomplete: 'username',
      autocapitalize: 'none', spellcheck: false,
    });
    const password = makeField(form, 'Password', {
      type: 'password', minLength: 12, maxLength: 128, autocomplete: creating ? 'new-password' : 'current-password',
    });
    if (creating) form.append(el('small', 'cm-hint', 'Use a unique password of at least 12 characters. Password recovery is unavailable in this preview.'));
    form.append(submitButton(creating ? 'Create preview account' : 'Sign in'));
    const switchMode = el('p', 'cm-switch', creating ? 'Already have an account? ' : 'New to Messenger? ');
    switchMode.append(button(creating ? 'Sign in' : 'Create an account', () => {
      mode = creating ? 'login' : 'signup';
      alert.textContent = '';
      renderAuth();
      body.querySelector('form input')?.focus();
    }, 'cm-link'));
    form.append(switchMode);
    requestForm(form, async () => {
      const result = await api(mode, { username: username.value, displayName: display?.value, password: password.value });
      password.value = '';
      await signedIn(result);
    });
    area.append(form);
    body.append(guest, area);
  }

  function storyLink(article) {
    const link = el('a', 'cm-story');
    link.href = article.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    const source = el('span', 'cm-story-source', article.source);
    source.prepend(icon('paper'));
    link.append(source, el('strong', '', article.title), el('span', 'cm-story-link', 'Read original article'));
    return link;
  }

  function returnToInbox() {
    queuedStory = null;
    alert.textContent = '';
    renderInbox();
    void refresh();
  }

  function renderShare() {
    setView('share');
    const story = queuedStory;
    const form = el('form', 'cm-sheet');
    form.append(el('h2', '', 'Share a story'), storyLink(story.article));
    const label = el('label', 'cm-field', 'Send to');
    const select = el('select');
    select.required = true;
    for (const chat of chats.filter(item => item.status === 'accepted' && !item.blocked)) {
      const option = el('option', '', chat.self ? 'Notes to self' : chat.displayName + ' (@' + chat.username + ')');
      option.value = chat.id;
      select.append(option);
    }
    if (Array.from(select.options).some(option => option.value === active)) select.value = active;
    label.append(select);
    const actions = el('div', 'cm-form-actions');
    actions.append(button('Cancel', returnToInbox), submitButton('Send story'));
    form.append(label, el('small', 'cm-hint', 'Choose Notes to self or an accepted conversation.'), actions);
    requestForm(form, async () => {
      const id = select.value;
      await api('send', { id, article: story.article, text: '', clientId: story.key });
      queuedStory = null;
      await loadInbox();
      selectThread(id);
      mobileThread = true;
      renderInbox();
      void refresh();
      say('Story shared.');
    });
    body.append(form);
  }

  function selectThread(id) {
    if (active === id) return;
    active = id;
    messages = [];
    lastTag = '';
    hasMore = false;
    loadedThread = false;
  }

  function goToThread(id) {
    selectThread(id);
    mobileThread = true;
    body.classList.add('cm-mobile-thread');
    alert.textContent = '';
    renderContacts();
    renderThread();
    if (narrow.matches) thread.querySelector('h3')?.focus({ preventScroll: true });
    void refresh();
  }

  function leaveThread() {
    mobileThread = false;
    body.classList.remove('cm-mobile-thread');
    contacts.querySelector('[aria-current]')?.focus();
  }

  function renderInbox() {
    setView('inbox');
    body.classList.toggle('cm-mobile-thread', mobileThread);
    const sidebar = el('aside', 'cm-inbox');
    sidebar.setAttribute('aria-label', 'Conversation list');
    const top = el('div', 'cm-inbox-top');
    top.append(el('h2', '', 'Conversations'));
    const search = el('form', 'cm-search');
    search.setAttribute('role', 'search');
    const input = el('input');
    input.type = 'search';
    input.required = true;
    input.minLength = 3;
    input.maxLength = 25;
    input.autocapitalize = 'none';
    input.spellcheck = false;
    input.placeholder = 'Find by @username';
    input.setAttribute('aria-label', 'Find someone by exact username');
    const find = el('button', 'cm-search-submit', 'Find');
    find.type = 'submit';
    search.append(icon('search'), input, find);
    top.append(search);
    const results = el('div', 'cm-search-results');
    requestForm(search, async () => {
      const result = await api('search', undefined, { q: input.value.trim().replace(/^@/, '') });
      results.replaceChildren();
      const card = el('div', 'cm-search-result');
      if (!result.people.length) {
        const noResult = el('p', '', 'No match. Check the exact username.');
        noResult.setAttribute('role', 'status');
        card.append(noResult);
      }
      for (const person of result.people) {
        card.append(el('strong', '', person.displayName), el('small', '', '@' + person.username),
          button('Request chat', () => void task(async () => {
            const conversation = await api('request', { username: person.username });
            await loadInbox();
            results.replaceChildren();
            input.value = '';
            goToThread(conversation.id);
            say(conversation.status === 'pending' ? 'Chat request sent.' : 'Conversation opened.');
          })));
      }
      card.append(button('Close', () => { results.replaceChildren(); input.focus(); }, 'cm-link'));
      results.append(card);
    });
    contacts = el('div', 'cm-contacts');
    const account = el('div', 'cm-account');
    const accountName = el('div', 'cm-person');
    accountName.append(el('strong', '', profile.displayName), el('small', '', '@' + profile.username));
    account.append(avatar(profile), accountName, button('Sign out', () => void task(async () => {
      await api('logout', {});
      generation++;
      resetSession();
      queuedStory = null;
      mode = 'login';
      status.textContent = '';
      renderAuth();
    }), 'cm-link'));
    sidebar.append(top, results, contacts, account);
    thread = el('section', 'cm-thread');
    thread.setAttribute('aria-label', 'Open conversation');
    body.append(sidebar, thread);
    renderContacts();
    renderThread();
  }

  function chatName(chat) { return chat.self ? 'Notes to self' : chat.displayName; }

  function chatDetail(chat) {
    if (chat.blocked) return 'Blocked';
    if (chat.self) return 'Your saved stories and notes';
    if (chat.status === 'pending') return chat.incoming ? 'Wants to chat' : 'Request sent';
    if (chat.status === 'declined') return 'Request declined';
    return '@' + chat.username;
  }

  function renderContacts() {
    if (!contacts) return;
    const focused = contacts.contains(document.activeElement) ? document.activeElement.dataset.chat : '';
    contacts.replaceChildren();
    for (const chat of chats) {
      const row = button('', () => goToThread(chat.id), 'cm-contact');
      row.dataset.chat = chat.id;
      if (chat.id === active) row.setAttribute('aria-current', 'true');
      const name = el('span', 'cm-person');
      name.append(el('strong', '', chatName(chat)), el('small', '', chatDetail(chat)));
      row.append(avatar(chat, chat.self), name);
      if (Number(chat.unread) > 0) {
        const badge = el('span', 'cm-unread', String(chat.unread));
        badge.setAttribute('aria-label', chat.unread + ' unread messages');
        row.append(badge);
      }
      contacts.append(row);
      if (focused === chat.id) row.focus({ preventScroll: true });
    }
  }

  function conversationMenu(chat) {
    const menu = el('details', 'cm-menu');
    const toggle = el('summary');
    toggle.setAttribute('aria-label', 'Conversation options');
    toggle.append(icon('more'));
    const actions = el('div', 'cm-popover');
    actions.append(button(chat.blocked ? 'Unblock user' : 'Block user', () => {
      void respond(chat, chat.blocked ? 'unblock' : 'block');
    }), button('Report conversation', () => renderReport(chat)));
    menu.append(toggle, actions);
    return menu;
  }

  function emptyState(symbol, title, text) {
    const box = el('div', 'cm-empty');
    const mark = el('span', 'cm-empty-mark');
    mark.append(icon(symbol));
    box.append(mark, el('h4', '', title), el('p', '', text));
    return box;
  }

  function renderThread() {
    if (!thread) return;
    thread.replaceChildren();
    list = null;
    const chat = chats.find(item => item.id === active);
    const header = el('div', 'cm-thread-title');
    const back = button('Inbox', leaveThread, 'cm-back cm-link');
    header.append(back);
    if (chat) header.append(avatar(chat, chat.self));
    const name = el('div', 'cm-thread-name');
    const title = el('h3', '', chat ? chatName(chat) : 'Messages');
    title.tabIndex = -1;
    name.append(title, el('small', '', chat?.self ? 'Visible only to you' : chat ? '@' + chat.username : 'Choose a conversation'));
    header.append(name);
    if (chat && !chat.self) header.append(conversationMenu(chat));
    thread.append(header);
    if (!chat) {
      thread.append(emptyState('chat', 'Start a conversation', 'Find someone by their exact username.'));
      return;
    }
    if (chat.blocked) {
      thread.append(emptyState('chat', 'Messaging is blocked', 'Messages resume when both people have removed their block.'));
      return;
    }
    if (chat.status !== 'accepted') {
      const declined = chat.status === 'declined';
      const box = emptyState('chat', declined ? 'Request declined' : chat.incoming ? 'Chat request' : 'Request sent',
        declined ? 'This conversation is closed.' : chat.incoming ? 'Accept this request to exchange messages and headlines.' : 'You can start writing when your request is accepted.');
      if (chat.status === 'pending' && chat.incoming) {
        const actions = el('div', 'cm-form-actions');
        actions.append(button('Decline', () => void respond(chat, 'decline')),
          button('Accept', () => void respond(chat, 'accept'), 'cm-button cm-primary'));
        box.append(actions);
      }
      thread.append(box);
      return;
    }
    list = el('div', 'cm-message-list');
    list.setAttribute('role', 'region');
    list.setAttribute('aria-label', 'Conversation messages');
    list.tabIndex = 0;
    thread.append(list);
    renderMessages();
    thread.append(makeComposer(chat));
  }

  function makeComposer(chat) {
    const form = el('form', 'cm-compose');
    const text = el('textarea');
    text.rows = 1;
    text.maxLength = 2000;
    text.placeholder = chat.self ? 'Write a note…' : 'Write a message…';
    text.setAttribute('aria-label', chat.self ? 'Write a note' : 'Write a message');
    text.value = drafts.get(chat.id)?.text || '';
    const sizeInput = () => {
      text.style.height = 'auto';
      text.style.height = Math.min(112, text.scrollHeight) + 'px';
    };
    text.addEventListener('input', () => {
      drafts.set(chat.id, { text: text.value });
      sizeInput();
    });
    text.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        form.requestSubmit();
      }
    });
    const send = submitButton('Send');
    form.append(text, send);
    requestAnimationFrame(() => { if (text.isConnected) sizeInput(); });
    requestForm(form, async () => {
      if (!text.value.trim()) { text.focus(); return; }
      const draft = drafts.get(chat.id) || { text: text.value };
      draft.key ||= crypto.randomUUID();
      drafts.set(chat.id, draft);
      await api('send', { id: chat.id, text: draft.text, clientId: draft.key });
      if (drafts.get(chat.id) === draft) {
        drafts.delete(chat.id);
        text.value = '';
        sizeInput();
      }
      if (chat.id === active && view === 'inbox' && !panel.hidden) {
        lastTag = '';
        void refresh();
        say(chat.self ? 'Note saved.' : 'Message sent.');
      }
    });
    return form;
  }

  async function respond(chat, action) {
    await task(async () => {
      await api(action, { id: chat.id });
      await loadInbox();
      lastTag = '';
      if (view !== 'inbox') return;
      renderContacts();
      renderThread();
      void refresh();
    });
  }

  async function olderMessages() {
    const first = messages[0];
    if (!first || !list) return;
    const id = active;
    const previousList = list;
    const data = await api('messages', undefined, { id, before: String(first.time), beforeId: first.id });
    if (id !== active || previousList !== list) return;
    const height = list.scrollHeight;
    const top = list.scrollTop;
    const ids = new Set(messages.map(message => message.id));
    messages = [...data.messages.filter(message => !ids.has(message.id)), ...messages];
    hasMore = data.hasMore;
    renderMessages(false);
    list.scrollTop = top + list.scrollHeight - height;
  }

  function renderMessages(follow = true) {
    if (!list) return;
    const previousTop = list.scrollTop;
    list.replaceChildren();
    if (!loadedThread) {
      list.append(el('p', 'cm-wait', 'Loading messages…'));
      return;
    }
    if (!messages.length) {
      const self = chats.find(item => item.id === active)?.self;
      list.append(emptyState(self ? 'bookmark' : 'chat', self ? 'Keep a story here' : 'Start the conversation',
        self ? 'Tap Share on a news card, or write yourself a note below.' : 'Write a message or share a headline from Latest news.'));
      return;
    }
    if (hasMore) list.append(button('Load earlier messages', () => void task(olderMessages), 'cm-earlier cm-button'));
    const today = calendar.format(Date.now());
    const yesterday = calendar.format(Date.now() - 86400000);
    let day = '';
    for (const message of messages) {
      const date = calendar.format(message.time);
      if (day !== date) {
        list.append(el('div', 'cm-date', date === today ? 'Today' : date === yesterday ? 'Yesterday' : date));
        day = date;
      }
      const bubble = el('div', 'cm-bubble' + (message.mine ? ' mine' : ''));
      if (message.article) bubble.append(storyLink(message.article));
      if (message.text) bubble.append(el('p', '', message.text));
      const time = el('time', 'cm-time', clock.format(message.time) + ' IST');
      time.dateTime = new Date(message.time).toISOString();
      time.title = date + ', ' + time.textContent;
      bubble.append(time);
      list.append(bubble);
    }
    list.scrollTop = follow ? list.scrollHeight : previousTop;
  }

  function canRefresh() {
    return !panel.hidden && !document.hidden && profile && view === 'inbox';
  }

  function visibleThread() {
    return narrow.matches && !mobileThread ? '' : active;
  }

  async function refresh() {
    if (!canRefresh()) return;
    if (polling) { refreshPending = true; return; }
    polling = true;
    const entry = generation;
    const requested = visibleThread();
    try {
      const result = await api('state', undefined, { id: requested });
      if (!result || !canRefresh() || entry !== generation || requested !== visibleThread()) return;
      lastTag = result.tag;
      const before = chats.find(chat => chat.id === active);
      const changed = JSON.stringify(chats) !== JSON.stringify(result.conversations);
      chats = result.conversations;
      if (changed) { updateBadge(); renderContacts(); }
      const current = chats.find(chat => chat.id === active);
      if (before?.status !== current?.status || before?.blocked !== current?.blocked) renderThread();
      if (!current || !requested || !Array.isArray(result.messages) || !list) return;

      const first = result.messages[0];
      const older = messages.filter(message => first && message.time > Date.now() - 30 * 86400000 &&
        (message.time < first.time || (message.time === first.time && message.id < first.id)));
      const next = [...older, ...result.messages];
      const more = older.length ? hasMore : result.hasMore;
      const redraw = !loadedThread || more !== hasMore || messages.length !== next.length ||
        messages.some((message, index) => message.id !== next[index].id);
      if (redraw) {
        const last = next.at(-1);
        const follow = !loadedThread || list.scrollHeight - list.scrollTop - list.clientHeight < 70 ||
          (last?.mine && last.id !== messages.at(-1)?.id);
        messages = next;
        hasMore = more;
        loadedThread = true;
        renderMessages(follow);
      }
      const newest = messages.at(-1);
      if (current.unread && newest && lastSeen.get(requested) !== newest.id) {
        await api('read', { id: requested, seen: newest.time });
        if (entry === generation) lastSeen.set(requested, newest.id);
      }
    } catch (error) {
      if (canRefresh() && entry === generation) { lastTag = ''; showError(error); }
    } finally {
      polling = false;
      if (refreshPending) { refreshPending = false; void refresh(); }
    }
  }

  function renderReport(chat) {
    setView('report');
    const form = el('form', 'cm-sheet');
    form.append(el('h2', '', 'Report conversation'), el('p', 'cm-sub', 'Reports are stored privately. This preview has no staffed moderation team.'));
    const label = el('label', 'cm-field', 'Describe the problem');
    const text = el('textarea');
    Object.assign(text, { required: true, minLength: 5, maxLength: 1000, rows: 4 });
    label.append(text);
    const actions = el('div', 'cm-form-actions');
    actions.append(button('Cancel', returnToInbox), submitButton('Submit report'));
    form.append(label, actions);
    requestForm(form, async () => {
      await api('report', { id: chat.id, reason: text.value });
      returnToInbox();
      say('Report saved for review.');
    });
    body.append(form);
  }

  shell.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const details = shell.querySelector('details[open]');
    if (details) { details.open = false; details.querySelector('summary').focus(); }
  });
  setInterval(() => void refresh(), 15000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
  narrow.addEventListener('change', () => { lastTag = ''; void refresh(); });
  globalThis.News69Chat = {
    button(item) {
      const share = button('Share', () => {
        queuedStory = { article: { title: item.headline, source: item.source, url: item.url }, key: crypto.randomUUID() };
        if (panel.hidden) openTab();
        else void showMessenger();
      }, 'chat-share-button');
      share.setAttribute('aria-label', 'Share in chat: ' + item.headline);
      share.title = 'Share in Messenger';
      return share;
    },
  };
})();
