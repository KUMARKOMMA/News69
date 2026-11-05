/* Owner-only email controls reuse the existing authenticated API and CSRF token. */
'use strict';
let emailOwnerRevision=0;
let emailOwnerState=null;
function emailOwnerNote(text,error=false){const host=document.getElementById('email-owner-status');host.textContent=text;host.classList.toggle('email-error',error);}
function paintEmailOwner(state){
 emailOwnerState=state;emailOwnerRevision=state.settings.revision;
 document.getElementById('email-enabled').checked=state.settings.enabled;
 document.getElementById('email-send-time').value=state.settings.send_time;
 document.getElementById('email-timezone').value=state.settings.timezone;
 document.getElementById('email-count-total').textContent=state.subscribers;
 document.getElementById('email-count-confirmed').textContent=state.confirmed;
 document.getElementById('email-count-used').textContent=state.allowance.reserved_24h;
 document.getElementById('email-count-remaining').textContent=state.setup.remaining===null?'—':state.setup.remaining;
 const missing=state.setup.missing;
 document.getElementById('email-setup-note').textContent=missing.length?'Missing environment settings: '+missing.join(', '):!state.setup.live_enabled?'Live sending is locked. Configuration can be verified and emails previewed; no test or subscriber email will be sent.':!state.setup.provider_verified?'Verify the free plan, sender and owner address before testing.':'Brevo is verified. Provider allowance is checked again before every submission.';
 document.getElementById('email-owner-test').disabled=!state.setup.live_enabled||missing.length>0||!state.setup.owner_verified||state.setup.remaining===null||state.setup.remaining<=0;
 const host=document.getElementById('email-delivery-history');host.replaceChildren();
 for(const record of state.deliveries){const row=document.createElement('tr');for(const text of [formatTime(record.created_at),record.kind,record.status,record.attempts,record.error||'—']){const cell=document.createElement('td');cell.textContent=String(text);row.append(cell);}host.append(row);}
 if(!state.deliveries.length){const row=document.createElement('tr'),cell=document.createElement('td');cell.colSpan=5;cell.textContent='No email delivery records.';row.append(cell);host.append(row);}
 emailOwnerNote(!state.setup.live_enabled?'Live delivery locked · '+(state.settings.enabled?'daily schedule enabled':'daily digests paused'):state.settings.enabled?'Daily digests enabled · '+state.settings.send_time+' '+state.settings.timezone:'Daily digests paused');
}
async function loadEmailDigest(){try{paintEmailOwner(await api('email'));}catch(error){emailOwnerNote(error.message,true);}}
document.getElementById('email-owner-reload').addEventListener('click',loadEmailDigest);
document.getElementById('email-settings-form').addEventListener('input',changed);
document.getElementById('email-settings-form').addEventListener('submit',async event=>{
 event.preventDefault();const button=document.getElementById('email-save-settings');button.disabled=true;
 try{await api('email/settings',{method:'POST',body:JSON.stringify({revision:emailOwnerRevision,enabled:document.getElementById('email-enabled').checked,send_time:document.getElementById('email-send-time').value,timezone:document.getElementById('email-timezone').value})});dirty=false;await loadEmailDigest();emailOwnerNote('Email schedule saved. Existing news refresh and bot settings are unchanged.');}
 catch(error){emailOwnerNote(error.message,true);}finally{button.disabled=false;}
});
document.getElementById('email-check-provider').addEventListener('click',async()=>{
 const button=document.getElementById('email-check-provider');button.disabled=true;
 try{const result=await api('email/check',{method:'POST',body:'{}'});if(result.state)paintEmailOwner(result.state);emailOwnerNote(result.note);}
 catch(error){emailOwnerNote(error.message,true);}finally{button.disabled=false;}
});
document.getElementById('email-preview-load').addEventListener('click',()=>{
 const frame=document.getElementById('email-preview-frame');frame.hidden=false;document.getElementById('email-preview-empty').hidden=true;
 frame.src='/admin/api/email/preview?kind='+encodeURIComponent(document.getElementById('email-preview-kind').value);
});
document.getElementById('email-owner-test').addEventListener('click',async()=>{
 const button=document.getElementById('email-owner-test');if(button.disabled)return;
 if(!window.confirm('Send one real test digest to the configured verified owner address? This uses the daily allowance.'))return;
 button.disabled=true;
 try{const result=await api('email/test',{method:'POST',body:JSON.stringify({request_id:crypto.randomUUID()})});emailOwnerNote(result.note);setTimeout(loadEmailDigest,3000);}
 catch(error){emailOwnerNote(error.message,true);}finally{await loadEmailDigest();}
});
