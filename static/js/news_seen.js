/* Browser-local seen status; a half-visible card for five seconds counts as seen. */
(() => {
  'use strict';
  const list = document.getElementById('news-list');
  if (!list || typeof IntersectionObserver !== 'function') return;
  const key = 'news69:seen:v1', lifetime = 7 * 86400000;
  let delay = 5;
  try { const site = JSON.parse(document.body.dataset.site || '{}'); const value = Number(site.new_badge_seconds); if (Number.isInteger(value) && value >= 1 && value <= 60) delay = value; } catch { /* Keep the five-second default. */ }
  let seen = {};
  try {
    const raw = localStorage.getItem(key);
    if (raw && raw.length < 300000) {
      const saved = JSON.parse(raw);
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
        seen = Object.fromEntries(Object.entries(saved).filter(([id, at]) =>
          /^[0-9a-f]{20}$/.test(id) && Number.isFinite(at) && at <= Date.now() && Date.now() - at < lifetime));
      }
    }
  } catch { /* In-memory tracking still works when storage is unavailable. */ }
  const timers = new Map(), watching = new Set();
  function cancel(card) { clearTimeout(timers.get(card)); timers.delete(card); }
  function mark(card) {
    cancel(card);
    if (document.hidden || !card.isConnected || !card.getClientRects().length) return;
    seen[card.dataset.articleId] = Date.now();
    seen = Object.fromEntries(Object.entries(seen).sort((a,b) => b[1]-a[1]).slice(0,3000));
    try { localStorage.setItem(key, JSON.stringify(seen)); } catch { /* Optional persistence. */ }
    for (const other of watching) if (other.dataset.articleId === card.dataset.articleId) {
      other.querySelector('.news-new-badge')?.remove(); cancel(other); observer.unobserve(other); watching.delete(other);
    }
  }
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      cancel(entry.target);
      if (!document.hidden && entry.isIntersecting && entry.intersectionRatio >= 0.5 && !seen[entry.target.dataset.articleId]) {
        timers.set(entry.target, setTimeout(() => mark(entry.target), delay * 1000));
      }
    }
  }, {threshold:0.5});
  function scan() {
    for (const card of watching) if (!card.isConnected) {cancel(card);observer.unobserve(card);watching.delete(card);}
    for (const card of list.querySelectorAll('.news-card[data-article-id]')) {
      const id = card.dataset.articleId;
      if (!/^[0-9a-f]{20}$/.test(id) || seen[id] || watching.has(card)) continue;
      const meta = card.querySelector('.news-meta');
      if (!meta) continue;
      const badge = document.createElement('span');
      badge.className = 'news-new-badge'; badge.textContent = 'NEW';
      meta.append(badge); watching.add(card); observer.observe(card);
    }
  }
  new MutationObserver(scan).observe(list,{childList:true,subtree:true});
  document.addEventListener('visibilitychange', () => {
    for (const card of watching) {cancel(card);observer.unobserve(card);if (!document.hidden) observer.observe(card);}
  });
  scan();
})();

