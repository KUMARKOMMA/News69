const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const util = require('node:util');

(async () => {
  const password = 'fixture-password-only';
  const hash = 'scrypt:16384:8:1$fixture-salt$' + crypto.scryptSync(password, 'fixture-salt', 64, {N:16384,r:8,p:1}).toString('hex');
  const env = {NEWS69_ADMIN_BRIDGE_SECRET:'local-test-signing-secret-at-least-32-characters',NEWS69_ADMIN_PASSWORD_HASH:hash};
  const storage = new Map();
  const context = vm.createContext({Buffer,URL,Response,Date,console,structuredClone,process:{env}});
  const mocks = {
    'node:crypto':crypto, 'node:util':util,
    './lib/atomic.mjs':{mutateJSON:async(k,f,fn)=>{const value=storage.has(k)?storage.get(k):f;const out=fn(value);storage.set(k,value);return out;}},
    './lib/email.mjs':{emailAdmin:()=>{}},
    './lib/publishing.mjs':{publishingStatus:()=>{},publishingAction:()=>{}},
    './lib/migration.mjs':{migrationStatus:()=>{},queueMigration:()=>{},queueLegacyDatabase:()=>{},pullLegacy:()=>{}},
    './lib/default-policies.json':{default:{}},
    './lib/feeds.mjs':{DEFAULT_SETTINGS:{},defaultAdminState:()=>({})},
    './lib/feed-fetch.mjs':{fetchFeed:()=>{},validatePublicUrl:()=>{}},
    './lib/news.mjs':{itemsFromXml:()=>{}},
    './lib/telegram.mjs':{adminTelegramState:()=>{},saveTelegramState:()=>{}},
    './lib/background.mjs':{triggerBackground:()=>{}},
    './lib/store.mjs':{
      readJSON:async (k,f)=>storage.has(k)?storage.get(k):f,
      writeJSON:async (k,v)=>storage.set(k,v),
      jsonResponse:(v,status=200,headers={})=>Response.json(v,{status,headers}),
    },
  };
  const modules = new Map();
  async function link(name) {
    if(modules.has(name))return modules.get(name);
    let module;
    if(name==='./lib/password.mjs') {
      module=new vm.SourceTextModule(readFileSync('netlify/functions/lib/password.mjs','utf8'),{context});
    } else {
      const values=mocks[name]; if(!values)throw Error('Unexpected import '+name);
      module=new vm.SyntheticModule(Object.keys(values),function(){for(const [k,v] of Object.entries(values))this.setExport(k,v);},{context});
    }
    modules.set(name,module);
    await module.link(link);return module;
  }
  const admin=new vm.SourceTextModule(readFileSync('netlify/functions/admin.mjs','utf8'),{context});
  await admin.link(link);await admin.evaluate();
  const base='https://fixture.example';
  const config=await admin.namespace.default(new Request(base+'/admin/api/login-config'));
  const form=await config.json();
  assert.equal(form.available,true);
  const cookie=config.headers.get('set-cookie').split(';')[0];
  assert.match(config.headers.get('set-cookie'),/Secure; HttpOnly; SameSite=Strict/);
  const request=(overrides={})=>new Request(base+'/admin/api/password-session',{method:'POST',headers:{Origin:base,Cookie:cookie,'X-CSRF-Token':form.csrf,'Content-Type':'application/json',...overrides.headers},body:JSON.stringify({password:overrides.password??password})});
  assert.equal((await admin.namespace.ownerPasswordSession(request({headers:{Origin:'https://other.example'}}))).status,403);
  assert.equal((await admin.namespace.ownerPasswordSession(request({headers:{'X-CSRF-Token':'invalid'}}))).status,403);
  assert.equal((await admin.namespace.ownerPasswordSession(request({password:'wrong'}))).status,401);
  const accepted=await admin.namespace.ownerPasswordSession(request());
  assert.equal(accepted.status,200);
  const ownerCookie=accepted.headers.get('set-cookie').split(';')[0];
  const sessionRequest=()=>new Request(base+'/admin/api/state',{headers:{Cookie:ownerCookie}});
  assert.equal((await admin.namespace.default(sessionRequest())).status,200);
  env.NEWS69_ADMIN_PASSWORD_HASH=hash+'00';
  assert.equal((await admin.namespace.default(sessionRequest())).status,401);
  env.NEWS69_ADMIN_PASSWORD_HASH=hash;
  for(const value of storage.values())if(value?.expires_at)value.expires_at=Date.now()-1;
  assert.equal((await admin.namespace.default(sessionRequest())).status,401);
  for(let i=0;i<3;i++)await admin.namespace.ownerPasswordSession(request({password:'wrong'}));
  assert.equal((await admin.namespace.ownerPasswordSession(request())).status,429);
  assert.equal((await admin.namespace.default(new Request(base+'/admin/api/password-session',{method:'POST'}))).status,404);
  console.log('Password login: origin, CSRF, credential rejection, secure session, expiry, hash invalidation and throttling passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
