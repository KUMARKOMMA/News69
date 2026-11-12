/* Per-tab appearance only: existing navigation, data and refreshes remain authoritative. */
(() => {
  'use strict';
  const body = document.body;
  let enabled = true;
  try { enabled = JSON.parse(body.dataset.site || '{}').tab_themes_enabled !== false; } catch { /* Server-rendered class remains the fallback. */ }
  const tabs = Array.from(document.querySelectorAll('.dashboard-tabs [role="tab"]'));
  function apply(animate = false) {
    body.classList.toggle('tab-themes', enabled);
    const tab = tabs.find(node => node.getAttribute('aria-selected') === 'true');
    if (!tab) return;
    body.dataset.tabTheme = tab.id.replace(/^tab-/, '');
    const panel = document.getElementById(tab.getAttribute('aria-controls'));
    if (!panel) return;
    panel.classList.remove('tab-theme-enter');
    if (enabled && animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      void panel.offsetWidth;
      panel.classList.add('tab-theme-enter');
    }
  }
  const observer = new MutationObserver(records => {
    if (records.some(record => record.target.getAttribute('aria-selected') === 'true')) apply(true);
  });
  tabs.forEach(tab => observer.observe(tab, {attributes:true, attributeFilter:['aria-selected']}));
  document.addEventListener('news69:tab-themes', event => {
    if (typeof event.detail !== 'boolean' || enabled === event.detail) return;
    enabled = event.detail;
    if (!enabled) document.querySelectorAll('.tab-theme-enter').forEach(panel => panel.classList.remove('tab-theme-enter'));
    apply();
  });
  apply(true);
})();

