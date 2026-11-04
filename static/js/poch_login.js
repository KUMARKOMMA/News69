(() => {
  'use strict';
  let ticket=location.hash.slice(1);
  history.replaceState(null,'',location.pathname);
  const button=document.getElementById('continue'),result=document.getElementById('result');
  if(!/^[A-Za-z0-9_-]{32,128}$/.test(ticket)){button.disabled=true;result.textContent='Open a fresh link using /news69 in @poch69bot.';}
  button.addEventListener('click',async()=>{
    button.disabled=true;
    try{
      const response=await fetch('/admin/poch/session',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({ticket})});
      ticket='';
      if(!response.ok)throw new Error('Login expired or unavailable. Send /news69 for a fresh link.');
      location.replace('/admin');
    }catch(error){ticket='';result.textContent='Login expired or unavailable. Send /news69 for a fresh link.';}
  });
})();
