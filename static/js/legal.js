(() => {
  'use strict';
  fetch('/api/site', { cache: 'no-store' })
    .then((response) => response.ok ? response.json() : null)
    .then((data) => {
      if (!data) return;
      const settings = data.settings || {};
      if (settings.name) {
        document.title = document.title.replace(/^[^·]+/, settings.name);
        const brand = document.querySelector('.legal-brand > span:last-child');
        const caption = brand?.querySelector('.brand-caption');
        if (brand && caption) brand.firstChild.textContent = settings.name;
      }
      if (settings.email) {
        const link = document.querySelector('.legal-contact a');
        if (link) { link.href = `mailto:${settings.email}`; link.textContent = `Email ${settings.contact || 'News69'}`; }
      }
      const policy = data.policies?.[document.body.dataset.policy];
      if (typeof policy === 'string') {
        document.querySelector('.legal-contents')?.remove();
        document.querySelectorAll('[id^="section-"]').forEach((node) => node.remove());
        const output = document.querySelector('.custom-policy');
        if (output) { output.textContent = policy; output.hidden = false; }
      }
    })
    .catch(() => {});
})();

