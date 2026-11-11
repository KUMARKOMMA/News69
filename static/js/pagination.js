/* Progressive enhancement: existing Previous/Next still work without this script. */
(() => {
  'use strict';
  function pages(current,total) {
    total=Math.max(1,Math.floor(Number(total)||1));
    current=Math.max(1,Math.min(total,Math.floor(Number(current)||1)));
    if(total<=7)return Array.from({length:total},(_,i)=>i+1);
    const selected=new Set([1,total]);
    const start=Math.max(2,Math.min(current-2,total-5));
    const end=Math.min(total-1,Math.max(current+2,6));
    for(let page=start;page<=end;page++)selected.add(page);
    const result=[];
    for(const page of [...selected].sort((a,b)=>a-b)) {
      const previous=result.at(-1);
      if(typeof previous==='number' && page-previous===2)result.push(previous+1);
      else if(typeof previous==='number' && page-previous>2)result.push('…');
      result.push(page);
    }
    return result;
  }
  function render(id,current,total,select,disabled=false) {
    const host=document.getElementById(id);
    if(!host)return;
    const active=document.activeElement;
    const restore=host.contains(active),focusPage=active?.dataset?.page;
    const children=pages(current,total).map(page=>{
      if(typeof page!=='number') {
        const gap=document.createElement('span');gap.className='page-number-gap';
        gap.textContent=page;gap.setAttribute('aria-hidden','true');return gap;
      }
      const button=document.createElement('button');button.type='button';
      button.className='refresh-button page-number';button.textContent=String(page);
      button.dataset.page=String(page);button.disabled=disabled;
      button.setAttribute('aria-label','Go to page '+page);
      if(page===current){button.setAttribute('aria-current','page');button.setAttribute('aria-label','Page '+page+', current page');}
      button.addEventListener('click',()=>{if(!button.disabled && page!==current)select(page);});
      return button;
    });
    host.replaceChildren(...children);
    if(restore && !disabled) {
      const target=children.find(n=>n.dataset?.page===focusPage)||children.find(n=>Number(n.dataset?.page)===current);
      target?.focus({preventScroll:true});
    }
  }
  globalThis.News69Pagination={pages,render};
})();

