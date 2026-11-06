'use strict';
let publishingRevision=0;
const pub=id=>document.getElementById('publishing-'+id);
function publishingValues(){
 const publishers=pub('source-mode').value==='all'?[]:[...pub('sources').querySelectorAll('input:checked')].map(n=>n.value);
 if(pub('source-mode').value==='selected'&&!publishers.length)throw Error('Select at least one publisher.');
 return {revision:publishingRevision,enabled:pub('enabled').checked,channel:pub('channel').value.trim(),
   format:pub('format').value,region:pub('region').value,include_brief:pub('brief').checked,publishers};
}
async function loadPublishing(){
 try{
  const state=await api('publishing'),settings=state.config;publishingRevision=settings.revision;
  pub('enabled').checked=settings.enabled;pub('channel').value='@'+settings.channel;
  pub('format').value=settings.format;pub('region').value=settings.region;pub('brief').checked=settings.include_brief;
  pub('source-mode').value=settings.publishers.length?'selected':'all';pub('sources').replaceChildren();
  for(const source of config.sources.filter(s=>s.enabled)){
   const label=document.createElement('label');label.className='check';const input=document.createElement('input');input.type='checkbox';input.value=source.id;input.checked=settings.publishers.includes(source.id);
   const text=document.createElement('span');text.textContent=source.name;label.append(input,text);pub('sources').append(label);
  }
  pub('sources').hidden=pub('source-mode').value==='all';
  pub('status').textContent=!state.delivery_unlocked?'Delivery is locked on the server. Nothing can be posted.':!settings.enabled?'Publishing is paused.':state.baseline_pending?'Enabled. Waiting for the baseline refresh; no old stories will be sent.':'Publishing is enabled for new scheduled headlines.';
  pub('counts').textContent=Object.entries(state.counts).map(([k,v])=>k+': '+v).join(' · ')||'No queued posts.';
  pub('history').replaceChildren();for(const row of state.history){const p=document.createElement('p');p.className='note';p.textContent='@'+row.channel+' · '+row.status+' · '+new Date(row.created_at*1000).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})+' IST'+(row.error?' · '+row.error:'');pub('history').append(p);}
 }catch(error){pub('status').textContent=error.message;}
}
document.addEventListener('click',event=>{if(event.target.closest('[data-screen="publishing"], [data-go="publishing"]'))loadPublishing();});
pub('reload').addEventListener('click',loadPublishing);
pub('source-mode').addEventListener('change',()=>{pub('sources').hidden=pub('source-mode').value==='all';});
pub('form').addEventListener('submit',async event=>{
 event.preventDefault();const button=pub('save');button.disabled=true;
 try{await api('publishing',{method:'POST',body:JSON.stringify({action:'settings',config:publishingValues()})});await loadPublishing();}
 catch(error){pub('status').textContent=error.message;}finally{button.disabled=false;}
});
pub('check').addEventListener('click',async()=>{const button=pub('check');button.disabled=true;try{const value=await api('publishing',{method:'POST',body:JSON.stringify({action:'check',channel:pub('channel').value})});pub('status').textContent=value.note;}catch(error){pub('status').textContent=error.message;}finally{button.disabled=false;}});
pub('preview').addEventListener('click',async()=>{try{const value=await api('publishing',{method:'POST',body:JSON.stringify({action:'preview',config:publishingValues()})});pub('preview-panel').hidden=false;pub('preview-text').textContent=value.text;}catch(error){pub('status').textContent=error.message;}});
