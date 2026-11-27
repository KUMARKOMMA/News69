/* Per-tab appearance only: existing navigation, data and refreshes remain authoritative. */
(() => {
  'use strict';
  const body = document.body;
  let enabled = true;
  try { enabled = JSON.parse(body.dataset.site || '{}').tab_themes_enabled !== false; } catch { /* Server-rendered class remains the fallback. */ }
  const tabs = Array.from(document.querySelectorAll('.dashboard-tabs [role="tab"]'));
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const siteThemePicker = document.getElementById('preview-site-theme');
  if (siteThemePicker) {
    siteThemePicker.value = document.documentElement.dataset.previewTheme || 'paper';
    function setSiteTheme(value) {
      document.documentElement.dataset.previewTheme = value;
      siteThemePicker.value = value;
      try { sessionStorage.setItem('news69-preview-theme', value); } catch {}
    }
    siteThemePicker.addEventListener('change', () => setSiteTheme(siteThemePicker.value));
    document.getElementById('theme')?.addEventListener('change', () => setSiteTheme('original'));
  }
  const picker = document.getElementById('motion-choice');
  if (picker) {
    try {
      const remembered = sessionStorage.getItem('news69-preview-motion');
      if (Array.from(picker.options).some(option => option.value === remembered)) picker.value = remembered;
    } catch { /* Preferences can stay in memory. */ }
    body.dataset.motionChoice = picker.value;
    picker.addEventListener('change', () => {
      body.dataset.motionChoice = picker.value;
      try { sessionStorage.setItem('news69-preview-motion', picker.value); } catch {}
      const tab = tabs.find(node => node.getAttribute('aria-selected') === 'true');
      const panel = tab && document.getElementById(tab.getAttribute('aria-controls'));
      if (panel && enabled && !reducedMotion.matches) {
        panel.classList.remove('tab-theme-enter');
        void panel.offsetWidth;
        panel.classList.add('tab-theme-enter');
      }
    });
  }
  let previousTab = null;
  function apply(animate = false) {
    body.classList.toggle('tab-themes', enabled);
    const tab = tabs.find(node => node.getAttribute('aria-selected') === 'true');
    if (!tab || tab === previousTab) return;
    body.dataset.tabTheme = tab.id.replace(/^tab-/, '');
    const from = previousTab;
    previousTab = tab;
    if (!from) return;
    document.getElementById(from.getAttribute('aria-controls'))?.classList.remove('tab-theme-enter');
    const panel = document.getElementById(tab.getAttribute('aria-controls'));
    if (panel && animate && enabled && !reducedMotion.matches) {
      panel.dataset.entryDirection = tabs.indexOf(tab) > tabs.indexOf(from) ? 'forward' : 'back';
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
  apply();
})();

