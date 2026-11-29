(() => {
  const button = document.getElementById('migration-check');
  const status = document.getElementById('migration-status');
  if (!button || !status) return;
  button.addEventListener('click', async () => {
    button.disabled = true;
    status.textContent = 'Checking the original archive and Kumar2…';
    try {
      const data = await api('migration/status');
      const source = data.legacy_archive_total ?? 'unavailable';
      status.textContent = `Seven-day archive: Netlify ${source}, Kumar2 ${data.archive_total}. Kumar2 settings revision: ${data.settings_revision}. ${data.private_backend === 'cloudflare' ? 'Owner dashboard reads from Cloudflare D1.' : 'Owner dashboard reads from the bot database.'}`;
    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
})();
