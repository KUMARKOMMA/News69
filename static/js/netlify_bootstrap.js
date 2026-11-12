/* Load owner settings before starting the static Netlify dashboard. */
async function news69NetlifySettings() {
  try {
    const response=await fetch('/api/site',{cache:'no-store',signal:AbortSignal.timeout(3500)});
    if(!response.ok)return;
    const data=await response.json();
    let previous={};try{previous=JSON.parse(document.body.dataset.site||'{}');}catch{}
    const settings={...previous,...data.settings};document.body.dataset.site=JSON.stringify(settings);
    document.body.dataset.articleAi=data.ai_available?'true':'false';
    document.dispatchEvent(new CustomEvent('news69:tab-themes',{detail:settings.tab_themes_enabled!==false}));
    document.dispatchEvent(new CustomEvent('news69:alerts-policy',{detail:settings.news_alerts_enabled!==false}));
    const tabs=document.getElementById('news-source-tabs');
    if(tabs&&Array.isArray(data.sources)) {
      for(const button of tabs.querySelectorAll('[data-source]'))if(button.dataset.source!=='all')button.remove();
      for(const feed of data.sources.filter(f=>f.enabled!==false&&f.tab!==false)) {
        const button=document.createElement('button');button.id='source-'+feed.id;button.type='button';button.role='tab';button.dataset.source=feed.id;button.dataset.name=feed.name;
        button.setAttribute('aria-selected','false');button.setAttribute('aria-controls','source-news-panel');button.tabIndex=-1;
        const label=document.createElement('span');label.className='source-tab-label';label.append(document.createTextNode(feed.name+' '));
        const count=document.createElement('span');count.className='source-tab-count';count.textContent='—';label.append(count);
        const newest=document.createElement('span');newest.className='source-tab-newest';newest.hidden=true;newest.textContent='Newest';label.append(newest);
        const time=document.createElement('small');time.className='source-tab-time';time.textContent='Waiting for story time';button.append(label,time);tabs.append(button);
      }
    }
  } catch { /* The existing page defaults remain available during an outage. */ }
}
