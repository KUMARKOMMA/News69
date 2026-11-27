import {test} from 'node:test';
import assert from 'node:assert/strict';
import {neonPoolOptions} from '../../preview/lib/neon.mjs';
import handler from '../../preview/functions/messenger.mjs';
test('Neon connection requires a Neon host and verified TLS',()=>{const config=neonPoolOptions('postgresql://preview_user:example_only@ep-preview-pooler.us-east-2.aws.neon.tech/neondb?sslmode=disable&sslrootcert=unsafe');assert.equal(config.ssl.rejectUnauthorized,true);assert.equal(config.enableChannelBinding,true);assert.equal(new URL(config.connectionString).searchParams.has('sslmode'),false);assert.equal(new URL(config.connectionString).searchParams.has('sslrootcert'),false);assert.equal(config.max,2);for(const value of [null,'bad','postgres://x:y@localhost/db','postgres://x:y@evil.example/db','http://x:y@ep-preview.neon.tech/db'])assert.throws(()=>neonPoolOptions(value))});
test('production refuses preview messaging before reading a database secret',async()=>{const response=await handler(new Request('https://news69.online/api/messenger'),{deploy:{context:'production'}});assert.equal(response.status,404)});
