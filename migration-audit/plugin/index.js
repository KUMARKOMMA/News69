const { createHash } = require('node:crypto');

function ordered(value) {
  if (Array.isArray(value)) return value.map(ordered);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])]));
  }
  return value;
}
const digest = value => createHash('sha256').update(JSON.stringify(ordered(value))).digest('hex');

module.exports.onBuild = async () => {
  if (process.env.CONTEXT !== 'deploy-preview') throw Error('Deploy Preview required');
  const { getStore } = await import('@netlify/blobs');
  const store = getStore({ name: 'news69-primary', consistency: 'strong' });
  const checks = {};
  for (const key of ['admin:state','email:state','telegram:state','publishing:state']) {
    const value = await store.get(key, {type:'json'});
    checks[key] = value ? {digest:digest(value)} : {present:false};
    if (value && key === 'email:state') {
      checks[key].subscribers = value.subscribers.length;
      checks[key].consentDigest = digest([...value.subscribers].sort((a,b)=>String(a.id).localeCompare(String(b.id))));
      checks[key].jobs = value.jobs.length;
    }
  }
  console.log('NEWS69_RECORD_CHECK ' + JSON.stringify(checks));
};