/* Apply owner-configured names to the public dashboard navigation. */
(() => {
  'use strict';
  try {
    const labels = JSON.parse(document.body.dataset.site || '{}').tab_labels || {};
    const ids = {news:'tab-news', markets:'tab-markets', assets:'tab-assets',
      horizon:'tab-horizon', weekly:'tab-weekly', telegram:'tab-telegram', contact:'tab-contact'};
    for (const [key, id] of Object.entries(ids)) {
      const button = document.getElementById(id);
      const label = labels[key];
      if (button && typeof label === 'string' && label.trim()) button.textContent = label;
    }
  } catch { /* Use the labels rendered in the HTML if saved settings are unavailable. */ }
})();
