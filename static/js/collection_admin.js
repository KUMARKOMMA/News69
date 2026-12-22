(() => {
  const defaults = { news: 300, markets: 300, commodities: 300, events: 3600, weekly: 21600, telegram: 300 };
  const labels = { news: 'Market news', markets: 'Market quotes', commodities: 'Commodities', events: 'Events', weekly: 'Last Week', telegram: 'Telegram / X' };
  const host = document.getElementById('collection-interval-controls');
  if (!host) return;
  for (const [name, seconds] of Object.entries(defaults)) {
    const card = document.createElement('label');
    card.className = 'label';
    card.textContent = labels[name] + ' · minutes';
    const input = document.createElement('input');
    input.type = 'number'; input.min = '5'; input.max = '1440'; input.step = '5';
    input.required = true; input.value = seconds / 60; input.className = 'field'; input.dataset.collection = name;
    card.append(input);
    const buttons = document.createElement('span');
    buttons.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;margin:8px 0 16px';
    for (const minutes of [5, 15, 60, 180, 360, 720]) {
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'btn'; button.textContent = minutes < 60 ? minutes + ' min' : minutes / 60 + ' hr';
      button.addEventListener('click', () => { input.value = minutes; input.dispatchEvent(new Event('input', { bubbles: true })); });
      buttons.append(button);
    }
    card.append(buttons); host.append(card);
  }
  function fill(values) {
    for (const input of host.querySelectorAll('input')) input.value = (values?.[input.dataset.collection] || defaults[input.dataset.collection]) / 60;
  }
  const proposed = document.createElement('button');
  proposed.type = 'button';
  proposed.className = 'btn';
  proposed.textContent = 'Fill proposed intervals';
  proposed.addEventListener('click', () => {
    fill({news:300, markets:300, commodities:900, events:10800, weekly:43200, telegram:300});
    host.querySelector('input').dispatchEvent(new Event('input', { bubbles: true }));
  });
  host.append(proposed);
  window.addEventListener('news69:collection-settings', event => fill(event.detail));
  if (typeof config !== 'undefined' && config?.settings) fill(config.settings.collection_intervals);
  window.news69CollectionValues = () => Object.fromEntries([...host.querySelectorAll('input')].map(input => [input.dataset.collection, Number(input.value) * 60]));
})();
