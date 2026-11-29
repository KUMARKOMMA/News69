/* Submit a password to the website; no credentials are stored in the browser. */
'use strict';
const form = document.getElementById('password-login');
const password = document.getElementById('admin-password');
const show = document.getElementById('show-password');
const submit = document.getElementById('sign-in');
const status = document.getElementById('login-status');
show.addEventListener('click', () => {
  const visible = password.type === 'password';
  password.type = visible ? 'text' : 'password';
  show.textContent = visible ? 'Hide' : 'Show';
  show.setAttribute('aria-pressed', String(visible));
});
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (submit.disabled) return;
  submit.disabled = true;
  status.textContent = 'Signing in…';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(form.dataset.endpoint, {
      method:'POST', credentials:'same-origin', cache:'no-store', signal:controller.signal,
      headers:{'Content-Type':'application/json','X-CSRF-Token':form.dataset.csrf},
      body:JSON.stringify({password:password.value})
    });
    const data = await response.json();
    password.value = '';
    if (!response.ok) {
      status.textContent = response.status === 429 ? 'Too many attempts. Wait a minute and try again.'
        : response.status === 403 ? 'Refresh this page and try again.'
        : response.status === 503 ? 'Password sign-in is not configured yet.'
        : response.status === 401 ? 'Incorrect password. Try again.' : 'Sign-in could not complete. Please retry shortly.';
      password.focus();
      return;
    }
    window.location.assign('/admin');
  } catch {
    password.value = '';
    status.textContent = 'Could not sign in. Check your connection and try again.';
  } finally {
    clearTimeout(timer);
    submit.disabled = false;
  }
});


(async () => {
  // Flask renders the sign-in state and CSRF token with the page.
  if (form.dataset.csrf) return;
  submit.disabled = true;
  try {
    const response = await fetch('/admin/api/login-config', {credentials:'same-origin', cache:'no-store'});
    const data = await response.json();
    if (!response.ok || !data.available) {status.textContent = 'Password sign-in is not configured yet.'; return;}
    form.dataset.csrf = data.csrf; password.disabled = false; submit.disabled = false; status.textContent = '';
  } catch {status.textContent = 'Could not load sign-in. Refresh to retry.';}
})();
