/* Short, non-looping transitions. Polling identical cards does not replay motion. */
(() => {
  'use strict';
  const preference=window.matchMedia('(prefers-reduced-motion: reduce)');
  const running=new Set(), signatures=new Map(), owned=new WeakMap();
  const styles={
    'news-list':['.news-card',{transform:'translateY(9px)'}],
    'history-list':['.news-card',{transform:'translateY(9px)'}],
    'telegram-posts':['.telegram-card',{transform:'translateX(12px)'}],
    indices:['.quote-card',{transform:'translateY(6px) scale(.985)'}],
    assets:['.asset-row',{transform:'translateX(9px)'}],
    events:['.event-card, .event-row',{transform:'translateX(-9px)'}],
    'weekly-markets':['.weekly-market-card',{transform:'translateY(7px)'}],
    'weekly-news':['.news-card',{transform:'translateY(7px)'}]
  };
  const previousNews = new WeakMap();
  function revealNews(host) {
    const cards = Array.from(host.querySelectorAll('.news-card')).filter(card => card.querySelector('h3 a'));
    if (!cards.length) return; // Loading placeholders can briefly replace the same stories.
    const previous = previousNews.get(host) || new Set();
    const visible = new Set();
    let position = 0;
    for (const card of cards) {
      const key = card.dataset.articleId || card.querySelector('h3 a').href;
      visible.add(key);
      if (previous.has(key) || preference.matches || typeof card.animate !== 'function') continue;
      if (card.id && location.hash === '#story=' + encodeURIComponent(card.dataset.articleId)) continue;
      const offset = position % 2 === 0 ? -12 : 12;
      const duration = 140;
      const animation = card.animate([
        {opacity: 0, transform: 'translateX(' + offset + 'px)'},
        {opacity: 1, transform: 'translateX(0)'}
      ], {duration, delay: position * duration, fill: 'backwards', easing: 'cubic-bezier(.15,.7,.25,1)'});
      position++;
      running.add(animation);
      animation.onfinish = animation.oncancel = () => running.delete(animation);
    }
    previousNews.set(host, visible);
  }
  function play(host,force=false) {
    if(document.hidden || !host.getClientRects().length)return;
    if (host.id === 'news-list' || host.id === 'history-list') { revealNews(host); return; }
    const [selector,start]=styles[host.id];
    const cards=[...host.querySelectorAll(selector)].slice(0,10);
    const signature=cards.map(card=>card.dataset.articleId || card.querySelector('h3,h4,.asset-name')?.textContent || card.textContent).join('|');
    const changed=signatures.get(host)!==signature;
    signatures.set(host,signature);
    if (preference.matches || (!changed && !force)) return;
    // The themed panel supplies a single transition when switching sections.
    if (force && document.body.classList.contains('tab-themes')) return;
    cards.forEach((card,index)=>{
      if(typeof card.animate!=='function')return;
      owned.get(card)?.cancel();
      const animation=card.animate([{...start,opacity:.35},{transform:'none',opacity:1}],
        {duration:280,delay:index*22,easing:'cubic-bezier(.2,.7,.2,1)'});
      running.add(animation);owned.set(card,animation);
      animation.onfinish=animation.oncancel=()=>running.delete(animation);
    });
  }
  const pending=new Set();let frame=0;
  function schedule(host,force=false) {
    if(force)host.motionForce=true;
    pending.add(host);
    if(frame)return;
    frame=requestAnimationFrame(()=>{
      frame=0;
      for(const node of pending){const force=node.motionForce;delete node.motionForce;play(node,force);}
      pending.clear();
    });
  }
  for(const id of Object.keys(styles)) {
    const host=document.getElementById(id);if(!host)continue;
    new MutationObserver(()=>schedule(host)).observe(host,{childList:true});
    schedule(host);
  }
  // Observe hidden changes so keyboard tab navigation gets the same transition.
  for(const panel of document.querySelectorAll('.dashboard-tabs [role=tab]')) {
    const content=document.getElementById(panel.getAttribute('aria-controls'));if(!content)continue;
    new MutationObserver(()=>{
      if(!content.hidden)for(const id of Object.keys(styles)){
        const host=document.getElementById(id);if(host&&content.contains(host))schedule(host,true);
      }
    }).observe(content,{attributes:true,attributeFilter:['hidden']});
  }
  function stop(){for(const animation of running)animation.cancel();running.clear();}
  preference.addEventListener('change',()=>{if(preference.matches)stop();});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stop();});
})();

