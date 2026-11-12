/* Verify exact-URL validators, metadata updates, deletion, and error recovery. */
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const source=fs.readFileSync(path.join(__dirname,'../../static/js/app.js'),'utf8');
const code=source.slice(source.indexOf('const feedResponses = new Map();'),source.indexOf('async function requestData('));
const replies=[],requests=[];
const context={fetch:async(url,options)=>{requests.push({url,options});return replies.shift();}};
vm.createContext(context);vm.runInContext(code,context);
function response(status,data,headers={}){
  return {status,ok:status>=200&&status<300,headers:{get:key=>headers[key]||null},
    json:async()=>{assert.notEqual(status,304,'304 must not parse an empty body');return data;}};
}
(async()=>{
 const all='/api/news?source=all',india='/api/news?source=india';
 replies.push(response(200,{status:'ok',items:[{id:'a'}],cache:{updated_at:'v1'}},{ETag:'W/"one"'}));
 await context.conditionalFeed(all);
 replies.push(response(304,null,{ETag:'W/"one"','X-Snapshot-Version':'v2','X-Updated-At':'new-check'}));
 const same=await context.conditionalFeed(all);
 assert.equal(same.data.items[0].id,'a');assert.equal(same.data.cache.updated_at,'v2');
 assert.equal(requests[1].options.headers['If-None-Match'],'W/"one"');
 replies.push(response(200,{status:'ok',items:[{id:'india'}]},{ETag:'W/"india"'}));
 await context.conditionalFeed(india);assert.equal(requests[2].options.headers['If-None-Match'],undefined);
 replies.push(response(200,{status:'ok',items:[{id:'post'}]},{ETag:'W/"posts"'}));
 await context.conditionalFeed('/api/telegram');
 replies.push(response(200,{status:'ok',items:[]},{ETag:'W/"empty"'}));
 const deleted=await context.conditionalFeed('/api/telegram');assert.equal(deleted.data.items.length,0);
 replies.push(response(503,{status:'unavailable',items:[]}));
 await context.conditionalFeed('/api/telegram');
 replies.push(response(200,{status:'ok',items:[]},{ETag:'W/"verified"'}));
 await context.conditionalFeed('/api/telegram');assert.equal(requests.at(-1).options.headers['If-None-Match'],undefined);
 console.log('PASS: conditional feeds handle 304 metadata, exact filter URLs, deleted posts and failed verification');
})().catch(error=>{console.error(error);process.exit(1)});
