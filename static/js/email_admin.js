/* Owner-only email controls reuse the existing authenticated API and CSRF token. */
'use strict';
let emailOwnerRevision=0;
let emailFormVersion=0;
let emailSaving=false;
function emailOwnerNote(text,error=false){const host=document.getElementById('email-owner-status');host.textContent=text;host.classList.toggle('email-error',error);}
function paintEmailOwner(state,updateForm=true){
 if(updateForm){
 document.getElementById('email-save-settings').disabled=emailSaving;
 emailOwnerRevision=state.settings.revision;
 document.getElementById('email-enabled').checked=state.settings.enabled;
 for(const slot of state.settings.slots){
  document.getElementById('email-'+slot.id+'-enabled').checked=slot.enabled;
  document.getElementById('email-'+slot.id+'-send').value=slot.send_time;
  document.getElementById('email-'+slot.id+'-start').value=slot.start_time;
  document.getElementById('email-'+slot.id+'-end').value=slot.end_time;
 }
 document.getElementById('email-delivery-delay').value=state.settings.delivery_delay_minutes ?? 20;
 document.getElementById('email-timezone').value=state.settings.timezone;
 }
 document.getElementById('email-count-total').textContent=state.subscribers;
 document.getElementById('email-count-confirmed').textContent=state.confirmed;
 document.getElementById('email-count-used').textContent=state.allowance.reserved_24h;
 document.getElementById('email-count-remaining').textContent=state.setup.remaining===null?'—':state.setup.remaining;
 const missing=state.setup.missing;
 document.getElementById('email-setup-note').textContent=missing.length?'Missing environment settings: '+missing.join(', '):!state.setup.live_enabled?'Live sending is locked. Configuration can be verified and emails previewed; no test or subscriber email will be sent.':!state.setup.provider_verified?'Verify the free plan, sender and owner address before testing.':'Brevo is verified. Provider allowance is checked again before every submission.';
 document.getElementById('email-owner-test').disabled=!state.setup.live_enabled||missing.length>0||!state.setup.owner_verified||state.setup.remaining===null||state.setup.remaining<=0;
 const host=document.getElementById('email-delivery-history');host.replaceChildren();
 for(const record of state.deliveries){const row=document.createElement('tr');for(const text of [formatTime(record.created_at),record.kind+(record.slot_id?' · '+record.slot_id:''),record.status,record.attempts,record.error||'—']){const cell=document.createElement('td');cell.textContent=String(text);row.append(cell);}host.append(row);}
 if(!state.deliveries.length){const row=document.createElement('tr'),cell=document.createElement('td');cell.colSpan=5;cell.textContent='No email delivery records.';row.append(cell);host.append(row);}
 const active=state.settings.slots.filter(slot=>slot.enabled).map(slot=>slot.id+' '+slot.send_time).join(' · ');
 emailOwnerNote((!state.setup.live_enabled?'Live delivery locked · ':'')+(state.settings.enabled&&active?active+' '+state.settings.timezone+' · delivery delay '+(state.settings.delivery_delay_minutes ?? 20)+' min':'Digests paused'));
}
async function loadEmailDigest(replaceForm=true){
 const version=emailFormVersion;
 try{
  const state=await api('email');
  const updateForm=replaceForm&&version===emailFormVersion;
  paintEmailOwner(state,updateForm);
  if(updateForm&&currentScreen==='email')dirty=false;
 }catch(error){emailOwnerNote(error.message,true);}
}
document.getElementById('email-owner-reload').addEventListener('click',()=>{
 if(!emailSaving&&confirmDiscard())loadEmailDigest();
});
document.getElementById('email-settings-form').addEventListener('input',()=>{
 emailFormVersion++;
 changed();
});
document.getElementById('email-settings-form').addEventListener('submit',async event=>{
 event.preventDefault();const button=document.getElementById('email-save-settings');
 if(button.disabled)return;
 const version=++emailFormVersion;
 emailSaving=true;
 button.disabled=true;
 try{const saved=await api('email/settings',{method:'POST',body:JSON.stringify({revision:emailOwnerRevision,enabled:document.getElementById('email-enabled').checked,delivery_delay_minutes:document.getElementById('email-delivery-delay').valueAsNumber,slots:['morning','evening'].map(id=>({id,enabled:document.getElementById('email-'+id+'-enabled').checked,send_time:document.getElementById('email-'+id+'-send').value,start_time:document.getElementById('email-'+id+'-start').value,end_time:document.getElementById('email-'+id+'-end').value})),timezone:document.getElementById('email-timezone').value})});
  const state=saved.settings&&saved.setup?saved:await api('email');
  const latest=version===emailFormVersion;
  paintEmailOwner(state,latest);
  emailOwnerRevision=state.settings.revision;
  if(latest&&currentScreen==='email')dirty=false;
  emailOwnerNote(latest?'Email schedule and delivery delay saved.':'Email schedule saved. Newer edits are still unsaved.');
 }
 catch(error){emailOwnerNote(error.message,true);}finally{emailSaving=false;button.disabled=false;}
});
document.getElementById('email-check-provider').addEventListener('click',async()=>{
 const button=document.getElementById('email-check-provider');button.disabled=true;
 try{const result=await api('email/check',{method:'POST',body:'{}'});if(result.state)paintEmailOwner(result.state,false);emailOwnerNote(result.note);}
 catch(error){emailOwnerNote(error.message,true);}finally{button.disabled=false;}
});
document.getElementById('email-preview-load').addEventListener('click',()=>{
 const frame=document.getElementById('email-preview-frame');frame.hidden=false;document.getElementById('email-preview-empty').hidden=true;
 frame.src='/admin/api/email/preview?kind='+encodeURIComponent(document.getElementById('email-preview-kind').value)+'&slot='+encodeURIComponent(document.getElementById('email-preview-slot').value);
});
document.getElementById('email-owner-test').addEventListener('click',async()=>{
 const button=document.getElementById('email-owner-test');if(button.disabled)return;
 if(!window.confirm('Send one real test digest to the configured verified owner address? This uses the daily allowance.'))return;
 button.disabled=true;
 try{const result=await api('email/test',{method:'POST',body:JSON.stringify({request_id:crypto.randomUUID(),slot_id:document.getElementById('email-preview-slot').value})});emailOwnerNote(result.note);setTimeout(()=>loadEmailDigest(false),3000);}
 catch(error){emailOwnerNote(error.message,true);button.disabled=false;}
});


// Full-list previews use the same owner-only route and never queue delivery.
document.getElementById('email-preview-slot').addEventListener('change',()=>{
 document.getElementById('email-preview-all').href='/admin/api/email/preview?kind=digest&format=text&slot='+encodeURIComponent(document.getElementById('email-preview-slot').value);
});


document.getElementById('email-webhook-setup')?.addEventListener('click',async()=>{
 const button=document.getElementById('email-webhook-setup');button.disabled=true;
 try{const result=await api('email/webhook-setup',{method:'POST',body:'{}'});emailOwnerNote(result.note);}
 catch(error){emailOwnerNote(error.message,true);}finally{button.disabled=false;}
});
