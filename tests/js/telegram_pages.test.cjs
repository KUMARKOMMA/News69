/* Actual Telegram renderers: pagination, expiry, admin timer validation. */
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
function node(tag,cls='',text=''){return {tag,className:cls,textContent:text,dataset:{},children:[],get childNodes(){return this.children;},attrs:{},value:'',events:{},append(...x){this.children.push(...x);},replaceChildren(...x){this.children=x;},setAttribute(k,v){this.attrs[k]=v;},contains(n){return this.children.includes(n);},scrollIntoView(){},addEventListener(k,v){this.events[k]=v;}};}
const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,node('div'));return nodes.get(id);};
const ctx=vm.createContext({$,window:{scrollTo:({top})=>assert.equal(top,0)},element:node,node,formatTime:t=>t,link:(url,label,cls)=>node('a',cls,label),document:{getElementById:$,activeElement:null,createElement:tag=>node(tag),createTextNode:text=>node('text','',text)},Date,Math,Number,telegram:{moderation:{default_expiry_minutes:30}}});
const run=s=>vm.runInContext(s,ctx);
vm.runInContext(fs.readFileSync('static/js/pagination.js','utf8'),ctx);
let source=fs.readFileSync('static/js/app.js','utf8');
run(source.slice(source.indexOf('let telegramItems ='),source.indexOf('let telegramLoad =')));
run("telegramItems=Array.from({length:21},(_,i)=>({id:String(i),text:'Post '+i}));renderTelegramPosts();");
assert.equal($('telegram-posts').children.length,10);assert.equal($('telegram-previous').disabled,true);
$('telegram-next').events.click();assert.equal($('telegram-posts').children.length,10);
$('telegram-next').events.click();assert.equal($('telegram-posts').children.length,1);assert.equal($('telegram-next').disabled,true);
$('telegram-page-numbers').children[1].events.click();assert.equal(run('telegramPage'),2);assert.equal($('telegram-page-numbers').children[1].attrs['aria-current'],'page');
run('telegramItems=telegramItems.slice(0,10);renderTelegramPosts();');assert.equal(run('telegramPage'),1);assert.equal($('telegram-pagination').hidden,false);
run("telegramItems=[{id:'expired',expires_at:'2000-01-01T00:00:00Z'}];renderTelegramPosts();");assert.equal($('telegram-posts').children.length,0);
source=fs.readFileSync('static/js/admin.js','utf8');run(source.slice(source.indexOf('const postPages ='),source.indexOf("$('save-post-lifetime').addEventListener")));
run("var posts=Array.from({length:21},(_,i)=>({id:String(i),text:'Post '+i}));renderPosts('published-posts',posts,false);");
assert.equal($('published-posts').children.filter(n=>n.className==='card').length,10);
const nav=$('published-posts').children.at(-1);nav.children.at(-1).events.click();assert.equal(run("postPages['published-posts']"),2);
run("postPages['published-posts']=3;renderPosts('published-posts',posts.slice(0,5),false);");assert.equal(run("postPages['published-posts']"),1);
assert.equal(run("postMinuteValue({value:'120'})"),120);
for(const value of ['', '0','10081','1.5','oops']){ctx.value=value;assert.throws(()=>run('postMinuteValue({value})'));}
console.log('Telegram checks passed: 10/10/1 pages, expiry removal, page clamping, admin pagination and timer validation.');

