/* Optional GA4 visits: enabled by default unless this browser opts out. */
'use strict';
(() => {
  const banner = document.getElementById('analytics-consent');
  if (!banner || location.pathname.startsWith('/admin')) return;
  const id = banner.dataset.measurementId;
  if (!/^G-[A-Z0-9]{6,20}$/.test(id)) return;
  const key = 'news69:analytics-consent:v1';
  const status = document.getElementById('analytics-status');
  let choice = 'granted', started = false, loader;
  try { choice = localStorage.getItem(key) === 'denied' ? 'denied' : 'granted'; } catch { /* Per-tab choice still works. */ }
  const cleanUrl = value => {
    try { const url = new URL(value); return url.origin + url.pathname; } catch { return ''; }
  };
  function start() {
    window['ga-disable-' + id] = false;
    if (started) return;
    started = true;
    window.dataLayer = window.dataLayer || [];
    window.gtag = window.gtag || function () { window.dataLayer.push(arguments); };
    window.gtag('js', new Date());
    window.gtag('config', id, {
      page_location: cleanUrl(location.href), page_referrer: cleanUrl(document.referrer),
      allow_google_signals: false, allow_ad_personalization_signals: false,
      cookie_flags: 'SameSite=Lax;Secure'
    });
    loader = document.createElement('script');
    loader.async = true;
    loader.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(id);
    const timeout = setTimeout(() => {
      if (choice === 'granted') status.textContent = 'Analytics could not load. Your news remains available.';
      console.warn('News69 analytics load timed out');
    }, 8000);
    loader.onload = () => { clearTimeout(timeout); };
    loader.onerror = () => {
      clearTimeout(timeout);
      if (choice === 'granted') status.textContent = 'Analytics unavailable or blocked. Your news remains available.';
      console.warn('News69 analytics script unavailable');
    };
    document.head.append(loader);
  }
  function removeCookies() {
    // Try the host and parent domains; browsers reject invalid/public-suffix domains.
    const labels = location.hostname.split('.');
    const domains = ['', ...labels.map((_,i) => '.' + labels.slice(i).join('.'))];
    for (const cookie of document.cookie.split(';')) {
      const name = cookie.trim().split('=')[0];
      if (!/^_ga(?:_|$)/.test(name)) continue;
      for (const domain of domains) document.cookie = name + '=; Max-Age=0; Path=/; SameSite=Lax; Secure' + (domain ? '; Domain=' + domain : '');
    }
  }
  function choose(value) {
    choice = value;
    let saved = true;
    try { localStorage.setItem(key, value); } catch { saved = false; }
    banner.hidden = true;
    if (value === 'granted') { status.textContent = 'Analytics allowed.'; start(); }
    else {
      window['ga-disable-' + id] = true;
      removeCookies(); status.textContent = 'Analytics off.';
    }
    if (!saved) status.textContent += ' Storage is blocked. Your choice applies to this page only.';
  }
  document.getElementById('analytics-allow').addEventListener('click', () => choose('granted'));
  document.getElementById('analytics-reject').addEventListener('click', () => choose('denied'));
  document.getElementById('analytics-preferences').addEventListener('click', () => {
    banner.hidden = false; document.getElementById('analytics-reject').focus();
  });
  window.addEventListener('storage', event => {
    if (event.key !== key) return;
    if (event.newValue !== 'denied') { choice = 'granted'; banner.hidden = true; start(); }
    else { choice = 'denied'; window['ga-disable-' + id] = true; removeCookies(); banner.hidden = event.newValue === 'denied'; status.textContent = 'Analytics off.'; }
  });
  if (choice === 'granted') start();
  else { window['ga-disable-' + id] = true; banner.hidden = choice === 'denied'; }
})();
