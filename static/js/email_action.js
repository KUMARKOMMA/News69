/* Tokens stay in memory, not cookies/localStorage; URL fragments are removed. */
'use strict';
const emailActionRoot=document.querySelector('[data-action]');
const emailActionButton=document.getElementById('email-action-button');
const emailActionStatus=document.getElementById('email-action-status');
const emailActionToken=new URLSearchParams(window.location.hash.slice(1)).get('token')||'';
window.history.replaceState(null,'',window.location.pathname);
async function finishEmailAction(){
 if(!emailActionToken){emailActionStatus.textContent='This link is invalid or incomplete. Please use the link from your email.';emailActionButton.disabled=true;return;}
 emailActionButton.disabled=true;
 try{
  const formResponse=await fetch('/api/email/form',{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(10000)});
  if(!formResponse.ok)throw Error('Could not verify the request. Please try again.');
  const form=await formResponse.json();
  const response=await fetch('/api/email/'+emailActionRoot.dataset.action,{method:'POST',credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(15000),headers:{'Content-Type':'application/json','X-CSRF-Token':form.csrf},body:JSON.stringify({token:emailActionToken})});
  const data=await response.json();if(!response.ok)throw Error('Could not complete the request. Please try again.');
  emailActionStatus.textContent=data.message;
 }catch(error){emailActionStatus.textContent=error.message;emailActionButton.disabled=false;}
}
emailActionButton.addEventListener('click',finishEmailAction);
if(emailActionRoot.dataset.action==='unsubscribe')finishEmailAction();

