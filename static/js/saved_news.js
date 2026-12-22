/* Browser-only bookmarks: text and original links, never publisher images or articles. */
(() => {
  'use strict';
  const KEY = 'news69:bookmarks:v1', LIMIT = 100, MAX_BYTES = 900000;
  const node = (tag, cls, text) => { const n=document.createElement(tag); n.className=cls||''; if(text)n.textContent=text; return n; };
  function normalize(item) {
    if (!item || typeof item !== 'object' || typeof item.url !== 'string' || item.url.length>2048) return null;
    let url; try { url=new URL(item.url); } catch { return null; }
    if (!['https:','http:'].includes(url.protocol) || url.username || url.password) return null;
    const headline=String(item.headline||'').slice(0,240).trim(); if(!headline)return null;
    const published=typeof item.published_at==='string'&&Number.isFinite(Date.parse(item.published_at))?new Date(item.published_at).toISOString():null;
    return {url:url.href,headline,source:String(item.source||'Publisher').slice(0,100),region:String(item.region||'').slice(0,30),
      summary:String(item.summary||'').slice(0,1000),published_at:published,summary_kind:String(item.summary_kind||'').slice(0,40)};
  }
  function read() {
    try {
      const raw=localStorage.getItem(KEY); if(!raw||raw.length>MAX_BYTES)return [];
      const values=JSON.parse(raw);if(!Array.isArray(values))return [];
      const seen=new Set();
      return values.map(normalize).filter(v=>v&&!seen.has(v.url)&&seen.add(v.url)).slice(0,LIMIT);
    } catch { return []; }
  }
  let saved=read(),page=1;
  const open=document.getElementById('saved-news-open');
  const status=document.getElementById('saved-news-status');
  const dialog=document.getElementById('saved-news-dialog');
  const list=document.getElementById('saved-news-list');
  let noticeTimer;
  const say=text=>{status.textContent=text;clearTimeout(noticeTimer);noticeTimer=setTimeout(()=>{status.textContent='';},7000);};
  function sync() {
    open.textContent='Saved ('+saved.length+')';
    document.querySelectorAll('[data-bookmark-url]').forEach(b=>{
      const active=saved.some(v=>v.url===b.dataset.bookmarkUrl);
      b.textContent=active?'Saved ✓':'Save';
      b.setAttribute('aria-pressed',String(active));
      b.setAttribute('aria-label',(active?'Unsave: ':'Save: ')+b.dataset.bookmarkHeadline);
    });
  }
  function commit(next) {
    try {const raw=JSON.stringify(next);if(raw.length>MAX_BYTES)throw Error('limit');localStorage.setItem(KEY,raw);}
    catch {say('Could not save in this browser. Storage may be full or blocked.');return false;}
    saved=next;sync();if(dialog.open)render();return true;
  }
  function button(item) {
    const record=normalize(item);if(!record)return node('span');
    const b=node('button','bookmark-button');b.type='button';
    b.dataset.bookmarkUrl=record.url;b.dataset.bookmarkHeadline=record.headline;
    const active=saved.some(v=>v.url===record.url);b.textContent=active?'Saved ✓':'Save';
    b.setAttribute('aria-pressed',String(active));b.setAttribute('aria-label',(active?'Unsave: ':'Save: ')+record.headline);
    b.addEventListener('click',()=>{
      saved=read();
      const exists=saved.some(v=>v.url===record.url);
      if(!exists&&saved.length>=LIMIT){say('100 stories saved. Remove a story before saving another.');return;}
      if(commit(exists?saved.filter(v=>v.url!==record.url):[record,...saved]))say(exists?'Story removed.':'Saved on this browser.');
    });return b;
  }
  function actions(item, {shareOriginal = false, filters = {}} = {}) {
    const record = normalize(item);
    if (!record) return node('span');
    const group = node('div', 'news-card-actions');
    const share = node('button', 'bookmark-button news-share-button', 'Share');
    share.type = 'button';
    share.setAttribute('aria-label', 'Share: ' + record.headline);
    share.addEventListener('click', async () => {
      const canonical = document.querySelector('link[rel="canonical"]')?.href;
      const isDeployPreview = window.location.hostname.startsWith('deploy-preview-');
      const origin = isDeployPreview ? window.location.origin + '/' : (canonical || window.location.origin + '/');
      // Only public filter selections travel in the link. Keep search text private.
      const fragment = new URLSearchParams({story:item.id});
      for (const key of ['source', 'sector', 'region']) {
        const value = filters[key];
        if (value && value !== 'all' && value !== 'All') fragment.set(key, value);
      }
      const shareUrl = shareOriginal ? record.url : new URL('/#' + fragment, origin).href;
      if (typeof navigator.share === 'function') {
        try {
          await navigator.share({
            title: record.headline,
            text: shareOriginal ? 'Read the original story from ' + record.source : 'Read this story on News69',
            url: shareUrl
          });
          say('Choose an app to share this story.');
          return;
        } catch (error) {
          if (error?.name === 'AbortError') {
            say('Sharing cancelled.');
            return;
          }
        }
      }
      try {
        await navigator.clipboard.writeText(shareUrl);
        say('Story link copied.');
      } catch {
        window.prompt('Copy the story link:', shareUrl);
      }
    });
    group.append(button(record), share);
    return group;
  }
  function render() {
    const pages=Math.max(1,Math.ceil(saved.length/7));page=Math.min(pages,Math.max(1,page));list.replaceChildren();
    for(const item of saved.slice((page-1)*7,page*7)){
      const card=node('article','saved-story');const meta=node('div','saved-story-meta',item.source+(item.region?' · '+item.region:''));
      const time=node('time','',item.published_at?new Intl.DateTimeFormat('en-IN',{timeZone:'Asia/Kolkata',day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(item.published_at))+' IST':'Publication time unavailable');
      if(item.published_at)time.dateTime=item.published_at;meta.append(time);
      const h=node('h3'),a=node('a','',item.headline);a.href=item.url;a.target='_blank';a.rel='noopener noreferrer';h.append(a);
      const brief=node('p','',item.summary||'No saved brief. Read the original article for details.');
      const remove=node('button','bookmark-button','Remove');remove.type='button';remove.setAttribute('aria-label','Remove: '+item.headline);
      remove.addEventListener('click',()=>{saved=read();if(commit(saved.filter(v=>v.url!==item.url)))say('Story removed.');});
      card.append(meta,h,brief,remove);list.append(card);
    }
    if(!saved.length)list.append(node('p','saved-empty','No saved stories yet. Use Save on a news card.'));
    document.getElementById('saved-news-page').textContent='Page '+page+' of '+pages;
    document.getElementById('saved-news-prev').disabled=page===1;document.getElementById('saved-news-next').disabled=page===pages;
  }
  open.addEventListener('click',()=>{saved=read();page=1;sync();render();dialog.showModal();});
  document.getElementById('saved-news-close').addEventListener('click',()=>dialog.close());
  document.getElementById('saved-news-prev').addEventListener('click',()=>{page--;render();});
  document.getElementById('saved-news-next').addEventListener('click',()=>{page++;render();});
  window.addEventListener('storage',e=>{if(e.key===KEY||e.key===null){saved=read();sync();if(dialog.open)render();}});
  globalThis.News69Saved={button, actions};sync();
})();

