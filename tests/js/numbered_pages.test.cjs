const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const nodes=new Map();let active=null;
function node(){return {children:[],dataset:{},attrs:{},disabled:false,
 setAttribute(k,v){this.attrs[k]=v;},addEventListener(k,fn){this[k]=fn;},
 replaceChildren(...items){this.children=items;},contains(n){return this.children.includes(n);},
 focus(){active=this;}};}
const document={getElementById:id=>nodes.get(id),get activeElement(){return active;},createElement:node};
const context=vm.createContext({document,Set,Array,Math,Number});
vm.runInContext(fs.readFileSync('static/js/pagination.js','utf8'),context);
const {pages,render}=context.News69Pagination;
assert.deepEqual([...pages(1,5)],[1,2,3,4,5]);
assert.deepEqual([...pages(50,100)],[1,'…',48,49,50,51,52,'…',100]);
assert.ok(pages(1,10000).length<=9);assert.ok(pages(10000,10000).includes(10000));
let selected=1;const host=node();nodes.set('news-page-numbers',host);
render('news-page-numbers',1,3,p=>selected=p);
assert.equal(host.children[0].attrs['aria-current'],'page');
host.children[1].click();assert.equal(selected,2);
active=host.children[1];render('news-page-numbers',2,3,p=>selected=p);
assert.equal(active.dataset.page,'2');assert.equal(active.attrs['aria-current'],'page');
render('news-page-numbers',2,3,p=>selected=p,true);host.children[2].click();assert.equal(selected,2);
render('news-page-numbers',1,1,()=>{});assert.equal(host.children.length,1);
render('missing',1,3,()=>{});
const app=fs.readFileSync('static/js/app.js','utf8');
assert.match(app,/render\('news-page-numbers'/);assert.match(app,/render\('telegram-page-numbers'/);
assert.match(app,/render\('history-page-numbers'/);assert.match(app,/await loadHistory\(page,true\)/);
assert.match(app,/historyBusy=true;renderHistoryPageNumbers\(true\)/);
const html=fs.readFileSync('templates/index.html','utf8');
for(const scope of ['news','history','telegram'])assert.ok(html.includes(`id="${scope}-page-numbers"`));
assert.ok(html.indexOf("filename='js/pagination.js'")<html.indexOf("filename='js/app.js'"));
console.log('Numbered page checks passed: direct selection, current page, focus, disabled state, large archives and renderer hooks.');
