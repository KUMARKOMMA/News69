'use strict';

(() => {
  const installButtons = [...document.querySelectorAll('[data-install-admin]')];
  let installPrompt;
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    installPrompt = event;
    for (const button of installButtons) button.hidden = false;
  });
  for (const button of installButtons) {
    button.addEventListener('click', async () => {
      const prompt = installPrompt;
      if (!prompt) return;
      installPrompt = null;
      for (const control of installButtons) control.hidden = true;
      await prompt.prompt();
    });
  }

  const credentialApi = window.PublicKeyCredential;
  const supported = typeof credentialApi?.parseCreationOptionsFromJSON === 'function' &&
    typeof credentialApi?.parseRequestOptionsFromJSON === 'function' &&
    typeof credentialApi?.prototype.toJSON === 'function';

  async function loginRequest(path, payload) {
    const csrf = document.getElementById('password-login').dataset.csrf;
    const response = await fetch('/admin/api/passkeys/' + path, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify(payload),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error?.message || 'Could not sign in.');
    return data;
  }

  function managementRequest(path, payload) {
    return api('passkeys/' + path, { method: 'POST', body: JSON.stringify(payload) });
  }

  async function usePasskey(mode, send) {
    const { id, publicKey } = await send(mode + '/options', {});
    const credential = mode === 'register'
      ? await navigator.credentials.create({ publicKey: credentialApi.parseCreationOptionsFromJSON(publicKey) })
      : await navigator.credentials.get({ publicKey: credentialApi.parseRequestOptionsFromJSON(publicKey) });
    if (!credential) throw new Error('No passkey was selected.');
    return send(mode + '/verify', { id, credential: credential.toJSON() });
  }

  function action(id, statusId, run) {
    const button = document.getElementById(id);
    if (!button) return;
    button.hidden = false;
    button.addEventListener('click', async () => {
      const status = document.getElementById(statusId);
      status.textContent = '';
      button.disabled = true;
      try {
        await run(status);
      } catch (error) {
        status.textContent = error.name === 'NotAllowedError' ? 'Passkey prompt closed or timed out.' : error.message;
      } finally {
        button.disabled = false;
      }
    });
  }

  if (supported) {
    action('login-owner-passkey', 'passkey-login-status', async () => {
      const result = await usePasskey('login', loginRequest);
      location.assign(result.redirect);
    });
    action('create-owner-passkey', 'passkey-settings-status', async status => {
      await usePasskey('register', managementRequest);
      status.textContent = 'Passkey saved. You can use it the next time you sign in.';
    });
  }
  action('revoke-owner-passkeys', 'passkey-settings-status', async status => {
    if (!window.confirm('Remove every News69 admin passkey? You can still sign in with your password or Telegram.')) return;
    await managementRequest('revoke', {});
    status.textContent = 'All passkeys removed.';
  });
})();
