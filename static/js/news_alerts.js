/* Optional in-site alerts use saved responses only; no polling or push permission. */
(function () {
  'use strict';
  function createTracker() {
    let context = null, last = null, seen = new Set();
    return {
      reset() { context = null; last = null; seen.clear(); },
      observe(data, scope) {
        if (!data || data.browser_cached || data.archive_fallback || data.refreshing ||
            ['pending', 'unavailable', 'loading'].includes(data.status) || !Array.isArray(data.items)) return [];
        const stamp = Date.parse(data.cron_completed_at);
        if (!Number.isFinite(stamp)) return [];
        const items = data.items.filter(item => item && typeof item.id === 'string');
        if (context !== scope || last === null) {
          context = scope; last = stamp; seen = new Set(items.map(item => item.id)); return [];
        }
        if (stamp <= last) return [];
        last = stamp;
        const added = [];
        for (const item of items) {
          if (!seen.has(item.id)) added.push(item);
          seen.add(item.id);
        }
        while (seen.size > 5000) seen.delete(seen.values().next().value);
        return added;
      }
    };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = {createTracker};
  if (typeof document === 'undefined') return;
  const tracker = createTracker(), key = 'news69:alerts:enabled:v1';
  const button = document.getElementById('news-alerts-open');
  const panel = document.getElementById('news-alerts-settings');
  const toggle = document.getElementById('news-alerts-enabled');
  const toast = document.getElementById('news-alert-toast');
  const title = document.getElementById('news-alert-title');
  const details = document.getElementById('news-alert-details');
  if (!button || !panel || !toggle || !toast) return;
  let siteEnabled = false;
  try { siteEnabled = JSON.parse(document.body.dataset.site || '{}').news_alerts_enabled === true; } catch { /* Wait for confirmed settings. */ }
  try { toggle.checked = localStorage.getItem(key) === 'true'; } catch { /* Session-only preference. */ }
  function dismiss() {
    if (toast.contains(document.activeElement)) button.focus();
    toast.hidden = true;
  }
  function closeSettings() { panel.hidden = true; button.setAttribute('aria-expanded', 'false'); button.focus(); }
  function updateLabel() { button.textContent = toggle.checked ? '🔔 News alerts: On' : '🔔 News alerts'; }
  function applyPolicy(enabled) {
    siteEnabled = enabled === true; button.hidden = !siteEnabled;
    if (!siteEnabled) { panel.hidden = true; button.setAttribute('aria-expanded', 'false'); toast.hidden = true; }
  }
  applyPolicy(siteEnabled);
  document.addEventListener('news69:alerts-policy', event => applyPolicy(event.detail));
  updateLabel();
  button.addEventListener('click', () => {
    panel.hidden = !panel.hidden;
    button.setAttribute('aria-expanded', String(!panel.hidden));
    if (!panel.hidden) toggle.focus();
  });
  document.getElementById('news-alerts-close').addEventListener('click', closeSettings);
  toggle.addEventListener('change', () => {
    try { localStorage.setItem(key, String(toggle.checked)); } catch { /* Optional persistence. */ }
    updateLabel(); dismiss();
  });
  window.addEventListener('storage', event => {
    if (event.key !== key && event.key !== null) return;
    toggle.checked = event.newValue === 'true'; updateLabel(); dismiss();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    if (!panel.hidden) closeSettings();
    dismiss();
  });
  document.getElementById('news-alert-dismiss').addEventListener('click', dismiss);
  document.getElementById('news-alert-view').addEventListener('click', () => {
    dismiss();
    document.dispatchEvent(new CustomEvent('news69:view-alert'));
  });
  document.addEventListener('news69:filters-changed', () => { tracker.reset(); dismiss(); });
  document.addEventListener('news69:snapshot', event => {
    const {data, scope, active} = event.detail;
    if (!data.browser_cached && typeof data.news_alerts_enabled === 'boolean') applyPolicy(data.news_alerts_enabled);
    const added = tracker.observe(data, scope);
    if (!siteEnabled || !toggle.checked || !active || document.hidden || !added.length) return;
    title.textContent = added.length + (added.length === 1 ? ' new headline is ready' : ' new headlines are ready');
    details.textContent = 'In your current news filters · ' + added.slice(0, 2).map(item => item.headline).join(' · ');
    toast.hidden = false;
  });
})();

