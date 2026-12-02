/* Authenticated owner controls. All content is rendered through textContent. */
'use strict';
const $=id=>document.getElementById(id);
function sourceTestRequest(source, usingFallback = false) {
 return api('source-test', {method:'POST', signal:AbortSignal.timeout(15000), body:JSON.stringify({
  url:usingFallback ? source.fallback_url : source.url, name:source.name,
  region:source.region, publisher_domain:source.publisher_domain, via_google:usingFallback || source.via_google
 })});
}
$('check-all-feeds').addEventListener('click', async () => {
 const button = $('check-all-feeds'), host = $('feed-health');
 const sources = (config?.sources || []).filter(source => source.enabled);
 button.disabled = true;
 notice('Checking enabled RSS feeds…');
 host.replaceChildren();
 try {
  let available = 0;
  for (let index = 0; index < sources.length && !$('admin-workspace').hidden; index += 3) {
   const batch = sources.slice(index, index + 3).map(async source => {
    try {
     const result = await sourceTestRequest(source).catch(error => {
      if (!source.fallback_url || $('admin-workspace').hidden) throw error;
      return sourceTestRequest(source, true);
     });
     return {source, result};
    } catch (error) { return {source, error}; }
   });
   for (const row of await Promise.all(batch)) {
    const checked = formatTime(new Date().toISOString());
    if (row.result) {
     available++;
     host.append(node('p', '', row.source.name + ' · ok · ' + row.result.count + ' usable entries · checked ' + checked));
    } else {
     host.append(node('p', '', row.source.name + ' · unavailable · checked ' + checked + ' · ' + row.error.message));
    }
   }
  }
  if (!$('admin-workspace').hidden) notice('RSS checks finished. ' + available + ' of ' + sources.length + ' enabled feeds responded.', available < sources.length);
 } finally { button.disabled = false; }
});
let postSourceRevision=0;
function sourceInfo(source){
 const available=source?.can_change===true;
 postSourceRevision=source?.revision??0;
 $('post-source-channel').value='@'+(source?.channel||'news69k');
 $('save-post-source').disabled=!available;
 $('test-post-source').disabled=!available;
 $('post-source-result').textContent=available?'Current source: @'+source.channel+'. The bot must be an administrator of the new public channel. Existing website copies keep their source and timers.':'Source switching is unavailable until the bot bridge is updated.';
}
$('change-post-source').addEventListener('click',async()=>{
 $('post-source-editor').hidden=!$('post-source-editor').hidden;
 if(!$('post-source-editor').hidden)try{sourceInfo(await api('telegram/source'));}catch(error){$('post-source-result').textContent=error.message;$('save-post-source').disabled=true;}
});
$('test-post-source').addEventListener('click',async()=>{const button=$('test-post-source');button.disabled=true;try{const value=await api('telegram/source-test',{method:'POST',body:JSON.stringify({channel:$('post-source-channel').value})});$('post-source-result').textContent=value.note;}catch(error){$('post-source-result').textContent=error.message;}finally{button.disabled=false;}});
$('save-post-source').addEventListener('click',async()=>{
 const channel=$('post-source-channel').value.trim();
 if(!window.confirm('Change future website imports to '+channel+'? Existing copies and expiry times are preserved.'))return;
 const button=$('save-post-source');button.disabled=true;
 try{const value=await api('telegram/source',{method:'POST',body:JSON.stringify({channel,revision:postSourceRevision})});sourceInfo(value.source);await loadTelegram(true);toast('Post source saved. Future imports use '+channel+'.');}
 catch(error){$('post-source-result').textContent=error.message;}
 finally{button.disabled=false;}
});
let config=null,csrfToken='',editId=null,selectedPolicy='privacy',telegram=null,policiesDraft={},dirty=false,busy=false,currentScreen='overview',telegramLoading=false,telegramPollTimer;
function node(tag,cls,value){const n=document.createElement(tag);if(cls)n.className=cls;if(value!==undefined)n.textContent=String(value);return n;}
function notice(message,error=false){$('admin-notice').textContent=message;$('admin-notice').style.color=error?'#ffaaaa':'';}
function toast(message){$('toast').textContent=message;$('toast').hidden=false;clearTimeout(toast.timer);toast.timer=setTimeout(()=>$('toast').hidden=true,5000);}
let linksController;
async function loadLinks() {
 const panel = document.querySelector('[data-panel="links"]');
 if (!panel) return;
 if (!document.querySelector('#admin-links-styles')) {
  const stylesheet = document.createElement('link');
  stylesheet.id = 'admin-links-styles';
  stylesheet.rel = 'stylesheet';
  stylesheet.href = panel.dataset.stylesheet;
  document.head.append(stylesheet);
 }
 try {
  if (!linksController) {
   const {createLinksController} = await import('./admin_links.js?v=2');
   linksController ??= createLinksController(api);
  }
  if (currentScreen === 'links' && !$('admin-workspace').hidden) await linksController.load();
 } catch (error) {
  $('links-status').textContent = 'Could not load Links. Reopen this tab to retry.';
 }
}
function showLogin(message){linksController?.clear();$('admin-workspace').hidden=true;$('admin-login').hidden=false;$('logout').hidden=true;if(message)$('login-message').textContent=message;}
async function api(path,options={}){
 const response=await fetch('/admin/api/'+path,{credentials:'same-origin',cache:'no-store',...options,headers:{...(options.body?{'Content-Type':'application/json','X-CSRF-Token':csrfToken}:{}),...options.headers}});
 if(response.status===401)showLogin('Session expired. Continue through your owner login.');
 const value=await response.json().catch(()=>null);
 if(!response.ok)throw Error(value?.error?.message||value?.note||`Request failed (HTTP ${response.status}). Try again.`);
 if(value===null)throw Error('The server returned an unexpected response. Try again.');
 return value;
}
function changed(){dirty=true;notice('Unsaved changes. Save the relevant section before leaving.');}
$('tabs-kill-all').addEventListener('change',()=>{for(const id of ['news','markets','assets','horizon','weekly','telegram'])$('tab-access-'+id).disabled=$('tabs-kill-all').checked;});

function confirmDiscard(){return !dirty||window.confirm('Discard unsaved changes and reload the saved configuration?');}
function screen(name){const entering=name!==currentScreen;if(entering&&dirty){if(!confirmDiscard())return;dirty=false;policiesDraft={...config.policies};fillSettings();renderPolicies();}currentScreen=name;document.querySelectorAll('[data-panel]').forEach(n=>n.hidden=n.dataset.panel!==name);document.querySelectorAll('[data-screen]').forEach(n=>{if(n.dataset.screen===name)n.setAttribute('aria-current','page');else n.removeAttribute('aria-current');});if(name==='telegram'){loadTelegram();scheduleTelegramPoll();}else clearTimeout(telegramPollTimer);if(name==='overview')overview();if(name==='email'&&entering)loadEmailDigest();if(name==='links'&&entering)loadLinks();window.scrollTo({top:0});}
function switchButton(label,enabled,handler){const button=node('button','switch');button.type='button';button.setAttribute('role','switch');button.setAttribute('aria-checked',String(enabled));button.setAttribute('aria-label',label);button.addEventListener('click',handler);return button;}
function formatTime(value){return value?new Date(value).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})+' IST':'Not recorded';}
async function load(){config=await api('state');csrfToken=config.csrf;dirty=false;policiesDraft={...config.policies};$('admin-workspace').hidden=false;$('admin-login').hidden=true;$('logout').hidden=false;renderSources();fillSettings();renderPolicies();renderHistory();overview();notice('Settings loaded. Changes are saved to the private website store.');if(location.hash==='#links'&&document.querySelector('[data-screen=links]'))screen('links');}
function overview(){if(!config)return;$('stats-enabled').textContent=config.sources.filter(s=>s.enabled).length;$('stats-tabs').textContent=config.sources.filter(s=>s.enabled&&s.tab).length;$('stats-rules').textContent=telegram?Object.values(telegram.moderation.rules).filter(Boolean).length:'—';$('stats-timer').textContent=config.settings.telegram_seconds+'s';const mock=$('website-mock');mock.replaceChildren(node('strong','',config.settings.name),node('p','','Latest News'));const tabs=node('div','mini-tabs');tabs.append(node('span','','All sources'));config.sources.filter(s=>s.enabled&&s.tab).forEach(s=>tabs.append(node('span','',s.name)));mock.append(tabs,node('div','mock-notice',config.settings.notice));}
function renderHistory(){const host=$('activity-list');host.replaceChildren();for(const event of config.audit){const row=node('div','activity'),label=node('div');label.append(node('span','',event.action),node('p','',formatTime(event.at)+' · '+event.actor));row.append(node('span','dot'),label);host.append(row);}if(!config.audit.length)host.append(node('p','empty','No saved configuration changes yet.'));}
async function persist(next){if(busy)throw Error('A save is already in progress');busy=true;try{config=await api('state',{method:'POST',body:JSON.stringify(next)});csrfToken=config.csrf;dirty=false;policiesDraft={...config.policies};renderSources();fillSettings();renderPolicies();renderHistory();overview();if(config.schedule_sync_pending){notice('Saved. Cloudflare timer sync is pending. Opening the public dashboard retries it.',true);}else{notice('Saved. Public website updates within about 30 seconds.');}toast('Saved to the database.');}finally{busy=false;}}
function renderSources(){const body=$('source-table');body.replaceChildren();for(const source of config.sources){if(!(source.name+' '+source.url).toLowerCase().includes($('source-search').value.toLowerCase()))continue;if($('source-region').value!=='All regions'&&source.region!==$('source-region').value)continue;if($('source-enabled').value==='on'&&!source.enabled||$('source-enabled').value==='off'&&source.enabled)continue;const row=node('tr'),publisher=node('td');publisher.append(node('span','source-name',source.name),node('small','',source.url),node('small','',source.via_google?'Via Google News':'Direct feed'));const enabled=node('td'),tab=node('td'),actions=node('td');enabled.append(switchButton('Enable '+source.name,source.enabled,()=>changeSourceToggle(source,'enabled')));tab.append(switchButton('Show tab for '+source.name,source.tab,()=>changeSourceToggle(source,'tab')));for(const [name,handler]of [['Check',()=>testSource(source)],['Edit',()=>openSource(source)],['Remove',()=>removeSource(source)]]){const b=node('button','btn'+(name==='Remove'?' danger':''),name);b.type='button';b.addEventListener('click',handler);actions.append(b);}row.append(publisher,node('td','',source.region),enabled,tab,actions);body.append(row);}if(!body.children.length){const row=node('tr'),td=node('td','empty','No matching sources.');td.colSpan=5;row.append(td);body.append(row);}}
async function changeSourceToggle(source,key){try{await persist({...config,sources:config.sources.map(s=>s.id===source.id?{...s,[key]:!s[key]}:s)});}catch(error){notice(error.message,true);}}
async function removeSource(source){if(!window.confirm('Remove '+source.name+' from the website sources? Existing browser snapshots may remain until refreshed.'))return;try{await persist({...config,sources:config.sources.filter(s=>s.id!==source.id)});}catch(error){notice(error.message,true);}}
async function testSource(source){notice('Checking '+source.name+'…');try{const value=await api('source-test',{method:'POST',body:JSON.stringify({url:source.url,publisher_domain:source.publisher_domain,via_google:source.via_google})});notice(source.name+': '+value.count+' recent entries. '+value.note);}catch(error){notice(error.message,true);}}
function openSource(source){editId=source?.id||null;$('source-dialog-title').textContent=source?'Edit news source':'Add news source';$('new-name').value=source?.name||'';$('new-url').value=source?.url||'';$('new-region').value=source?.region||'Macro';$('new-delivery').value=source?.via_google?'aggregator':'direct';$('new-domain').value=source?.publisher_domain||'';$('new-fallback').value=source?.fallback_url||'';$('new-enabled').checked=source?source.enabled:true;$('new-tab').checked=source?source.tab:true;$('source-error').textContent='';$('source-dialog').showModal();}
function sourceForm(){return {id:editId||'custom-'+crypto.randomUUID().slice(0,12),name:$('new-name').value.trim(),url:$('new-url').value.trim(),region:$('new-region').value,enabled:$('new-enabled').checked,tab:$('new-tab').checked,via_google:$('new-delivery').value==='aggregator',publisher_domain:$('new-domain').value.trim(),fallback_url:$('new-fallback').value.trim()};}
$('source-form').addEventListener('submit',async event=>{event.preventDefault();const submit=$('source-form').querySelector('[type=submit]');submit.disabled=true;try{const source=sourceForm();if((source.via_google||source.fallback_url)&&!source.publisher_domain)throw Error('Enter the original publisher domain for aggregator delivery.');await persist({...config,sources:editId?config.sources.map(s=>s.id===editId?source:s):[...config.sources,source]});$('source-dialog').close();screen('sources');}catch(error){$('source-error').textContent=error.message;}finally{submit.disabled=false;}});
$('validate-url').addEventListener('click',async()=>{const button=$('validate-url');button.disabled=true;$('source-error').textContent='Testing feed…';try{const source=sourceForm();const result=await api('source-test',{method:'POST',body:JSON.stringify(source)});$('source-error').textContent=result.count+' usable recent stories. '+result.note;}catch(error){$('source-error').textContent=error.message;}finally{button.disabled=false;}});
$('close-source').addEventListener('click',()=>$('source-dialog').close());document.querySelectorAll('[data-action=add]').forEach(b=>b.addEventListener('click',()=>openSource()));for(const id of ['source-search','source-region','source-enabled'])$(id).addEventListener('input',()=>{if(config)renderSources();});
function fillSettings(){const s=config.settings;window.dispatchEvent(new CustomEvent('news69:collection-settings',{detail:s.collection_intervals}));const access=s.tab_access||{};
 $('tabs-kill-all').checked=access.global===true;
 for(const id of ['news','markets','assets','horizon','weekly','telegram'])$('tab-access-'+id).checked=access.tabs?.[id]!==false;for(const id of ['news','markets','assets','horizon','weekly','telegram'])$('tab-access-'+id).disabled=access.global===true;for(const [id,key]of [['site-name','name'],['contact-name','contact'],['contact-email','email'],['contact-telegram-url','telegram_url'],['site-theme','theme'],['news-timer','news_seconds'],['quotes-timer','quotes_seconds'],['telegram-timer','telegram_seconds'],['new-badge-seconds','new_badge_seconds'],['footer-text','notice']])$(id).value=s[key];for(const [id,key]of [['news','news'],['markets','markets'],['assets','assets'],['horizon','horizon'],['weekly','weekly'],['telegram','telegram'],['contact','contact']])$('tab-label-'+id).value=(s.tab_labels||{})[key]||({news:'Latest news',markets:'Markets & indices',assets:'COMMODITIES',horizon:'EVENTS',weekly:'Last Week',telegram:'Telegram',contact:'Contact Us'})[key];$('tab-themes-enabled').checked=s.tab_themes_enabled!==false;$('saved-news').checked=s.saved_news;$('rss-images').checked=s.rss_images_enabled!==false;$('news-alerts-site').checked=s.news_alerts_enabled!==false;$('ai-summary').checked=s.ai_summary;$('ai-summary').disabled=!config.ai_available;$('ai-summary').closest('label').title=config.ai_available?'Uses the server’s configured AI provider':'Configure the AI key on the server before enabling summaries';}
$('settings-form').addEventListener('input',changed);$('settings-form').addEventListener('submit',async event=>{event.preventDefault();try{await persist({...config,settings:{collection_intervals:window.news69CollectionValues?.() || config.settings.collection_intervals,tab_access:{global:$('tabs-kill-all').checked,tabs:Object.fromEntries(['news','markets','assets','horizon','weekly','telegram'].map(id=>[id,$('tab-access-'+id).checked]))},name:$('site-name').value.trim(),contact:$('contact-name').value.trim(),email:$('contact-email').value.trim(),telegram_url:$('contact-telegram-url').value.trim(),theme:$('site-theme').value,tab_themes_enabled:$('tab-themes-enabled').checked,news_seconds:Number($('news-timer').value),quotes_seconds:Number($('quotes-timer').value),telegram_seconds:Number($('telegram-timer').value),new_badge_seconds:Number($('new-badge-seconds').value),tab_labels:Object.fromEntries(['news','markets','assets','horizon','weekly','telegram','contact'].map(k=>[k,$('tab-label-'+k).value.trim()])),saved_news:$('saved-news').checked,rss_images_enabled:$('rss-images').checked,news_alerts_enabled:$('news-alerts-site').checked,ai_summary:$('ai-summary').checked,notice:$('footer-text').value.trim()}});}catch(error){notice(error.message,true);}});
function renderPolicies(){const host=$('policy-tabs');host.replaceChildren();for(const [id,name]of [['privacy','Privacy'],['terms','Terms'],['disclaimer','Disclaimer']]){const button=node('button','btn',name);button.setAttribute('aria-pressed',String(id===selectedPolicy));button.addEventListener('click',()=>{policiesDraft[selectedPolicy]=$('policy-editor').value;selectedPolicy=id;renderPolicies();});host.append(button);}$('policy-title').textContent={privacy:'Privacy Policy',terms:'Terms of Use',disclaimer:'Investment Disclaimer'}[selectedPolicy];$('policy-editor').value=policiesDraft[selectedPolicy];$('policy-output').textContent=policiesDraft[selectedPolicy];}
$('policy-editor').addEventListener('input',()=>{changed();policiesDraft[selectedPolicy]=$('policy-editor').value;$('policy-output').textContent=$('policy-editor').value;});$('policy-save').addEventListener('click',async()=>{if(!window.confirm('Publish the edited policy pages to News69?'))return;try{await persist({...config,policies:{...policiesDraft,[selectedPolicy]:$('policy-editor').value}});}catch(error){notice(error.message,true);}});$('policy-reset').addEventListener('click',()=>{if(window.confirm('Discard this page’s unsaved text?')){policiesDraft[selectedPolicy]=config.policies[selectedPolicy];renderPolicies();dirty=false;}});
async function loadTelegram(force=false){if(telegramLoading||((dirty||busy)&&!force))return;telegramLoading=true;try{telegram=await api('telegram');renderTelegram();overview();}catch(error){notice(error.message,true);}finally{telegramLoading=false;}}
function renderTelegram(){const m=telegram.moderation;const sync=telegram.sync_status;const syncLine=$('telegram-sync-status');if(sync?.status==='ok')syncLine.textContent='Automatic channel sync is active · checked '+formatTime(sync.checked_at)+' · '+(sync.imported||0)+' added, '+(sync.blocked||0)+' blocked, '+(sync.reviewed||0)+' awaiting review'+(sync.paused?' · imports paused':'');else if(sync?.status==='failed')syncLine.textContent='Automatic channel sync failed · last attempt '+formatTime(sync.attempted_at)+' · '+(sync.error||'temporary error')+'. It will retry on the next scheduled run.';else syncLine.textContent='Automatic channel sync is waiting for its first scheduled run.';const host=$('rule-grid');host.replaceChildren();$('blocked-words').value=m.words;$('default-post-minutes').value=m.default_expiry_minutes??30;$('pause').textContent=telegram.feed.paused?'Resume imports':'Pause imports';$('pause-description').textContent=telegram.feed.paused?'Incoming website imports are paused.':'Incoming website imports are active.';for(const def of m.definitions){const row=node('div','rule'),label=node('div');label.append(node('h3','',def.name),node('p','',def.description));row.append(label,switchButton(def.name,m.rules[def.id],()=>{m.rules[def.id]=!m.rules[def.id];dirty=true;$('blocked-words').value=m.words;renderTelegram();notice('Unsaved moderation toggles. Choose Save rules.');}));host.append(row);}renderPosts('review-queue',m.pending,true);renderPosts('published-posts',telegram.feed.items,false);const decisions=$('moderation-decisions');decisions.replaceChildren();m.log.slice(0,20).forEach(d=>decisions.append(node('p','note','#'+d.id+' · '+d.outcome+' · '+formatTime(d.at)+(d.reasons.length?' · '+d.reasons.join(', '):''))));}
function scheduleTelegramPoll(){clearTimeout(telegramPollTimer);if(currentScreen==='telegram'&&!document.hidden)telegramPollTimer=setTimeout(async()=>{await loadTelegram();scheduleTelegramPoll();},30000);}
document.addEventListener('visibilitychange',scheduleTelegramPoll);
// Each admin list keeps its own page when posts are updated or removed.
const postPages = {};
function postMinuteValue(input) {
  const minutes = Number(input.value);
  if (!input.value.trim() || !Number.isInteger(minutes) || minutes < 1 || minutes > 10080) throw Error('Enter 1–10080 whole minutes (up to 7 days).');
  return minutes;
}
function renderPosts(id,items,review) {
  const host=$(id);host.replaceChildren();
  const pages=Math.max(1,Math.ceil(items.length/10));
  const page=postPages[id]=Math.min(pages,Math.max(1,postPages[id]||1));
  for(const post of items.slice((page-1)*10,page*10)) {
    const row=node('div','card');
    row.append(node('strong','','@'+(post.channel||(post.id.includes(':')?post.id.split(':')[0]:'news69k'))+' · #'+post.id.split(':').pop()+' · '+formatTime(post.published_at)),node('p','',post.text||'Media post'),node('p','note','Website expiry: '+(post.expires_at?formatTime(post.expires_at):'Auto-delete off')));
    async function change(button,payload) {
      button.disabled=true;
      try {await api('telegram',{method:'POST',body:JSON.stringify({...payload,id:post.id})});await loadTelegram(true);toast('Website post updated.');}
      catch(error){notice(error.message,true);}finally{button.disabled=false;}
    }
    for(const action of review?['approve','reject']:['delete']) {
      const label=action==='approve'?'Approve':action==='reject'?'Reject':'Delete website copy';
      const button=node('button','btn'+(action==='delete'?' danger':''),label);button.type='button';
      button.addEventListener('click',()=>{if(window.confirm(label+' for post #'+post.id+'? This affects the website copy only.'))change(button,{action});});row.append(button);
    }
    if(!review) {
      const label=node('label','label','Remaining time · minutes');
      const input=node('input','field');input.type='number';input.min='1';input.max='10080';input.step='1';input.required=true;
      input.value=String(post.expires_at?Math.min(10080,Math.max(1,Math.ceil((Date.parse(post.expires_at)-Date.now())/60000))):(telegram.moderation.default_expiry_minutes||30));
      label.append(input);row.append(label);
      const save=node('button','btn primary','Set timer');save.type='button';
      save.addEventListener('click',()=>{try{const minutes=postMinuteValue(input);change(save,{action:'expiry',enabled:true,minutes});}catch(error){notice(error.message,true);}});
      row.append(save,node('p','note','Counts from when you save. Telegram app messages are unchanged.'));
      if(post.expires_at){const cancel=node('button','btn','Cancel auto-delete');cancel.type='button';cancel.addEventListener('click',()=>change(cancel,{action:'expiry',enabled:false}));row.append(cancel);}
    }
    host.append(row);
  }
  if(!items.length)host.append(node('p','empty',review?'No posts awaiting review.':'No active website posts.'));
  if(pages>1){const nav=node('nav','footerbar');nav.setAttribute('aria-label',review?'Review post pages':'Published post pages');
    const prev=node('button','btn','← Previous'),next=node('button','btn','Next →');prev.type=next.type='button';prev.disabled=page===1;next.disabled=page===pages;
    prev.addEventListener('click',()=>{postPages[id]=page-1;renderPosts(id,items,review);});next.addEventListener('click',()=>{postPages[id]=page+1;renderPosts(id,items,review);});
    nav.append(prev,node('span','','Page '+page+' of '+pages+' · 10 posts per page'),next);host.append(nav);
  }
}
$('save-post-lifetime').addEventListener('click',async()=>{
  const button=$('save-post-lifetime');
  try{const minutes=postMinuteValue($('default-post-minutes'));button.disabled=true;
    await api('telegram',{method:'POST',body:JSON.stringify({action:'retention',minutes})});
    telegram.moderation.default_expiry_minutes=minutes;notice('Default timer saved for new posts. Existing deadlines are unchanged.');toast('Default timer saved.');
  }catch(error){notice(error.message,true);}finally{button.disabled=false;}
});
$('blocked-words').addEventListener('input',()=>{if(telegram){telegram.moderation.words=$('blocked-words').value;dirty=true;}});$('save-moderation').addEventListener('click',async()=>{if(!telegram)return;try{await api('telegram',{method:'POST',body:JSON.stringify({action:'rules',config:{rules:telegram.moderation.rules,words:$('blocked-words').value,revision:telegram.moderation.revision}})});await loadTelegram(true);dirty=false;notice('Moderation rules saved.');}catch(error){notice(error.message,true);}});$('pause').addEventListener('click',async()=>{if(!telegram)return;try{await api('telegram',{method:'POST',body:JSON.stringify({action:'pause',paused:!telegram.feed.paused})});await loadTelegram(true);}catch(error){notice(error.message,true);}});
$('check-services').addEventListener('click',async()=>{try{const value=await api('status');$('service-status').hidden=false;$('service-status').textContent=JSON.stringify(value,null,2);}catch(error){notice(error.message,true);}});
$('restore-backup').addEventListener('change',async()=>{const file=$('restore-backup').files[0];if(!file)return;try{if(file.size>150000)throw Error('Backup exceeds 150 KB');const backup=JSON.parse(await file.text());if(backup.format!=='news69-admin-backup-v1'||!backup.config)throw Error('Unsupported backup format');if(window.confirm('Replace sources, settings and policy text using this backup? Download a current backup first if needed.'))await persist({...backup.config,revision:config.revision});}catch(error){notice(error.message,true);}finally{$('restore-backup').value='';}});
$('reset-all').addEventListener('click',async()=>{if(!confirmDiscard())return;try{await load();if(currentScreen==='email')await loadEmailDigest();}catch(error){notice(error.message,true);}});$('logout').addEventListener('click',async()=>{try{await api('logout',{method:'POST',body:'{}'});showLogin('Signed out.');config=null;csrfToken='';}catch(error){notice(error.message,true);}});
document.querySelectorAll('[data-screen]').forEach(button=>button.addEventListener('click',()=>screen(button.dataset.screen)));document.querySelectorAll('[data-go]').forEach(button=>button.addEventListener('click',()=>screen(button.dataset.go)));window.addEventListener('beforeunload',event=>{if(dirty){event.preventDefault();event.returnValue='';}});
(async()=>{try{const params=new URLSearchParams(location.hash.slice(1));const ticket=params.get('ticket');if(ticket){window.history.replaceState(null,'',location.pathname);$('login-message').textContent='Verifying owner sign-in…';await api('session',{method:'POST',body:JSON.stringify({ticket})});}await load();}catch(error){showLogin(error.message);}})();






// Restoring appearance uses the existing authenticated, CSRF-protected settings save.
$('restore-original-theme').addEventListener('click', () => {
  $('tab-themes-enabled').checked = false;
  changed();
  notice('Original theme selected. Click Save site settings to apply it to the website.');
  $('tab-themes-enabled').focus();
});


