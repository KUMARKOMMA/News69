/* Apply owner-configured site settings fetched from the durable site store. */
(() => {
  'use strict';
  const apply = (settings) => {
    const labels = settings?.tab_labels || {};
    const ids = {news:'tab-news', markets:'tab-markets', assets:'tab-assets',
      horizon:'tab-horizon', weekly:'tab-weekly', telegram:'tab-telegram', contact:'tab-contact'};
    for (const [key, id] of Object.entries(ids)) {
      const button = document.getElementById(id);
      const label = labels[key];
      if (button && typeof label === 'string' && label.trim()) button.textContent = label;
    }
    if (typeof settings?.name === 'string' && settings.name.trim()) {
      document.title = settings.name;
      document.querySelectorAll('.brand > div, .legal-brand > span').forEach((node) => {
        const caption=node.querySelector('.brand-caption');
        if(caption){node.firstChild.textContent=settings.name;}
        else node.firstChild.textContent=settings.name;
      });
    }
    if (settings?.email && /^[^\s@]+@[^\s@]+$/.test(settings.email)) {
      document.querySelectorAll('.policy-content a[href^="mailto:"], #policy-content a[href^="mailto:"]').forEach(link => {
        const previous = link.href.slice(7);
        link.href = 'mailto:' + settings.email;
        if (link.textContent === previous) link.textContent = settings.email;
      });
    }
    const contact=document.querySelector('#panel-contact dl');
    if(contact){
      const values=contact.querySelectorAll('dd');
      if(values[0]&&settings.contact)values[0].textContent=settings.contact;
      if(values[1]&&settings.email){const link=values[1].querySelector('a');if(link){link.href='mailto:'+settings.email;link.textContent=settings.email;}}
      if(values[2]&&settings.telegram_url){const link=values[2].querySelector('a');if(link)link.href=settings.telegram_url;}
      const email=document.querySelector('.contact-email');if(email&&settings.email){email.href='mailto:'+settings.email;email.textContent='Email '+(settings.contact||'')+' ↗';}
    }
  };
  try{apply(JSON.parse(document.body.dataset.site||'{}'));}catch{}
  fetch('/api/site',{cache:'no-store'}).then(response=>response.ok?response.json():null).then(data=>apply(data?.settings)).catch(()=>{});
})();
