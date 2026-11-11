'use strict';
let publishingRevision=0, publishingTarget='primary', publishingLoading=false, publishingSaving=false, publishingDirty=false, publishingReady=false;
let publishingLoadSerial=0;
const pub=id=>document.getElementById('publishing-'+id);
function publishingValues(){
 const publishers=pub('source-mode').value==='all'?[]:[...pub('sources').querySelectorAll('input:checked')].map(n=>n.value);
 if(pub('source-mode').value==='selected'&&!publishers.length)throw Error('Select at least one publisher.');
 return {revision:publishingRevision,enabled:pub('enabled').checked,channel:pub('channel').value.trim(),
   interval_minutes:Number(pub('interval').value||0),format:pub('format').value,region:pub('region').value,include_brief:pub('brief').checked,publishers};
}
async function loadPublishing(){
 const serial=++publishingLoadSerial,target=publishingTarget;
 publishingLoading=true;publishingReady=false;pub('save').disabled=true;
 try{
  const overall=await api('publishing');
  if(serial!==publishingLoadSerial||target!==publishingTarget)return;
  const supported=Boolean(overall.destinations);
  pub('target').disabled=!supported;
  if(target==='secondary'&&!supported)throw Error('Deploy the updated bot bridge before configuring channel 2.');
  const state={...(overall.destinations?.[target]||overall),delivery_unlocked:overall.delivery_unlocked};
  const settings=state.config;publishingRevision=settings.revision;
  pub('enabled').checked=settings.enabled;pub('channel').value=settings.channel?(settings.channel.startsWith('-')?settings.channel:'@'+settings.channel):'';
  pub('interval').value=String(settings.interval_minutes||0);
  pub('format').value=settings.format;pub('region').value=settings.region;pub('brief').checked=settings.include_brief;
  pub('source-mode').value=settings.publishers.length?'selected':'all';pub('sources').replaceChildren();
  for(const source of config.sources.filter(s=>s.enabled)){
   const label=document.createElement('label');label.className='check';const input=document.createElement('input');input.type='checkbox';input.value=source.id;input.checked=settings.publishers.includes(source.id);
   const text=document.createElement('span');text.textContent=source.name;label.append(input,text);pub('sources').append(label);
  }
  pub('sources').hidden=pub('source-mode').value==='all';
  pub('status').textContent=!state.delivery_unlocked?'Delivery is locked on the server. Nothing can be posted.':!settings.enabled?'Publishing is paused.':state.baseline_pending?'Enabled. Waiting for the baseline refresh; no old stories will be sent.':'Publishing is enabled for new scheduled headlines.';
  pub('counts').textContent=Object.entries(state.counts).map(([k,v])=>k+': '+v).join(' · ')||'No queued posts.';
  pub('history').replaceChildren();for(const row of state.history){const p=document.createElement('p');p.className='note';p.textContent=(row.channel.startsWith('-')?row.channel:'@'+row.channel)+' · '+row.status+' · '+new Date(row.created_at*1000).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})+' IST'+(row.error?' · '+row.error:'');pub('history').append(p);}
  publishingDirty=false;publishingReady=true;
 }catch(error){pub('status').textContent=error.message;}
 finally{if(serial===publishingLoadSerial){publishingLoading=false;pub('save').disabled=!publishingReady;}}
}
document.addEventListener('click',event=>{if(event.target.closest('[data-screen="publishing"], [data-go="publishing"]'))loadPublishing();});
pub('reload').addEventListener('click',()=>{if(!publishingDirty||window.confirm('Discard unsaved destination settings?'))loadPublishing();});
pub('form').addEventListener('input',()=>{publishingDirty=true;});
pub('target').addEventListener('change',()=>{
 if(publishingSaving||(publishingDirty&&!window.confirm('Discard unsaved destination settings?'))){pub('target').value=publishingTarget;return;}
 publishingTarget=pub('target').value;pub('preview-panel').hidden=true;loadPublishing();
});
pub('source-mode').addEventListener('change',()=>{pub('sources').hidden=pub('source-mode').value==='all';});
pub('form').addEventListener('submit',async event=>{
 event.preventDefault();if(publishingLoading||publishingSaving||!publishingReady)return;
 publishingSaving=true;pub('target').disabled=true;const button=pub('save');button.disabled=true;
 try{await api('publishing',{method:'POST',body:JSON.stringify({action:'settings',target:publishingTarget,config:publishingValues()})});await loadPublishing();}
 catch(error){pub('status').textContent=error.message;}finally{publishingSaving=false;pub('target').disabled=false;button.disabled=false;}
});
pub('check').addEventListener('click',async()=>{const target=publishingTarget;const button=pub('check');button.disabled=true;try{const value=await api('publishing',{method:'POST',body:JSON.stringify({action:'check',channel:pub('channel').value})});if(target===publishingTarget)pub('status').textContent=value.note;}catch(error){pub('status').textContent=error.message;}finally{button.disabled=false;}});
pub('preview').addEventListener('click',async()=>{const target=publishingTarget;try{const value=await api('publishing',{method:'POST',body:JSON.stringify({action:'preview',config:publishingValues()})});if(target!==publishingTarget)return;pub('preview-panel').hidden=false;const output=pub('preview-text');
 output.textContent=value.text;
 if(value.posts?.length){
   output.replaceChildren();
   const digest=pub('format').value==='digest';
   let photoShown=false;
   for(const post of value.posts){
     if(post.image_url && (!digest || !photoShown)){
       const image=document.createElement('img');
       image.src=post.image_url;image.width=240;image.alt='Publisher RSS photo';
       image.referrerPolicy='no-referrer';image.onerror=()=>image.remove();
       output.append(image);photoShown=true;
     }
     const body=document.createElement('p');body.textContent=post.text;
     const link=document.createElement('a');link.className='btn';link.textContent=post.label;
     link.href=post.url;link.target='_blank';link.rel='noopener noreferrer';
     output.append(body,link);
     if(!digest) output.append(document.createTextNode('\nNews69 RSS · #N69RSS\n\n'));
   }
   if(digest) output.append(document.createTextNode('\nNews69 RSS · #N69RSS'));
 }}catch(error){pub('status').textContent=error.message;}});



