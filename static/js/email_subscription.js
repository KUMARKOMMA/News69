/* Explicit double opt-in; never store an email address in browser storage. */
'use strict';
const emailTrigger=document.getElementById('email-subscribe-open');
const emailDialog=document.getElementById('email-subscribe-dialog');
const emailForm=document.getElementById('email-subscribe-form');
const emailSubmit=document.getElementById('email-subscribe-submit');
const emailStatus=document.getElementById('email-subscribe-status');
let emailCsrf='';
emailTrigger.addEventListener('click',async()=>{
 emailDialog.showModal();emailSubmit.disabled=true;emailStatus.textContent='Checking availability…';
 try{
  const response=await fetch('/api/email/form',{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw Error('unavailable');
  const data=await response.json();emailCsrf=data.csrf;
  emailSubmit.disabled=!data.available;
  emailStatus.textContent=data.available?'Confirm your address before receiving any digest.':'Email subscriptions are not enabled yet. Please check back later.';
  if(data.available)document.getElementById('email-address').focus();
 }catch{emailStatus.textContent='Email signup is temporarily unavailable. Please try again later.';}
});
document.getElementById('email-close').addEventListener('click',()=>emailDialog.close());
emailDialog.addEventListener('close',()=>{emailForm.reset();emailTrigger.focus();});
emailForm.addEventListener('submit',async event=>{
 event.preventDefault();if(emailSubmit.disabled||!emailForm.reportValidity())return;
 emailSubmit.disabled=true;emailStatus.textContent='Submitting your request…';
 try{
  const response=await fetch('/api/email/subscribe',{method:'POST',credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(15000),headers:{'Content-Type':'application/json','X-CSRF-Token':emailCsrf},body:JSON.stringify({email:document.getElementById('email-address').value.trim(),consent:document.getElementById('email-consent').checked,website:document.getElementById('email-website').value})});
  const data=await response.json();
  if(!response.ok)throw Error(response.status===400?'Check your email address and tick the consent checkbox.':'Email signup is temporarily unavailable. Please try later.');
  emailStatus.textContent=data.message;emailForm.reset();
 }catch(error){emailStatus.textContent=error.name==='TimeoutError'?'The request timed out. Please try again later.':error.message;}
 finally{emailSubmit.disabled=false;}
});

