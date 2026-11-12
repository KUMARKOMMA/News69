/* No image proxy, safe lazy URLs, an off switch, and text-only failure behavior. */
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const src=fs.readFileSync(path.join(__dirname,'../../static/js/app.js'),'utf8');
const code=src.slice(src.indexOf('function rssStoryImage'),src.indexOf('function storyCard'));
const card={classList:{remove:name=>{card.removed=name;}}};
function node(tag){return {tagName:tag.toUpperCase(),attrs:{},children:[],events:{},setAttribute(k,v){this.attrs[k]=v;},append(v){this.children.push(v);},addEventListener(k,fn){this.events[k]=fn;},closest(){return card;},remove(){this.removed=true;}};}
const context={URL,siteConfig:{rss_images_enabled:true},document:{createElement:node},link:(url,label,cls)=>node('a'),fetch:()=>{throw Error('Image proxy must not be called')}};
vm.createContext(context);vm.runInContext(code,context);
const item={url:'https://example.com/story',headline:'Market news',image_url:'https://cdn.example.com/photo.jpg'};
const anchor=context.rssStoryImage(item),image=anchor.children[0];
assert.equal(image.src,item.image_url);assert.equal(image.loading,'lazy');assert.equal(image.decoding,'async');assert.equal(image.referrerPolicy,'no-referrer');
image.events.error();assert.equal(anchor.removed,true);assert.equal(card.removed,'has-story-image');
context.siteConfig.rss_images_enabled=false;assert.equal(context.rssStoryImage(item),null);
context.siteConfig.rss_images_enabled=true;
for(const url of ['http://example.com/x','https://127.0.0.1/x','https://secret.local/x','data:image/png;base64,abc','javascript:alert(1)']){
 assert.equal(context.rssStoryImage({...item,image_url:url}),null);
}
assert.equal(context.rssStoryImage({...item,image_url:null}),null);
console.log('PASS: direct lazy images, admin off switch, unsafe URL rejection, and text-only error fallback');
