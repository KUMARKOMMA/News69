/* Compact filter controls reuse existing filtering, history and pagination actions. */
document.addEventListener('DOMContentLoaded',()=>{
 'use strict';
 const host=document.getElementById('current-news-controls');
 const search=host.querySelector('.search-box');
 const row=document.createElement('div');row.className='clean-filter-selects';
 function field(label,id){
  const wrap=document.createElement('label');wrap.className='clean-filter-field';wrap.append(document.createTextNode(label));
  const select=document.createElement('select');select.id=id;select.setAttribute('aria-label',label);wrap.append(select);row.append(wrap);return select;
 }
 const source=field('Source','clean-source'),sector=field('Sector','clean-sector'),region=field('Region','clean-region');
 host.insertBefore(row,search);
 const bottom=document.createElement('div');bottom.className='clean-filter-bottom';
 const summary=document.createElement('span');summary.setAttribute('role','status');
 const actions=document.createElement('div');actions.className='clean-filter-actions';
 const clear=document.createElement('button');clear.type='button';clear.textContent='Clear filters';
 const history=document.createElement('button');history.type='button';history.textContent='◷ News History';
 actions.append(clear,history);bottom.append(summary,actions);host.after(bottom);
 function options(select,buttons,valueKey){
  const signature=buttons.map(b=>[b.dataset[valueKey],b.dataset.name||b.textContent.trim(),b.querySelector('.source-tab-count')?.textContent||'',b.getAttribute('aria-selected')||b.getAttribute('aria-pressed')].join(':')).join('|');
  if(select.dataset.signature===signature)return;
  select.dataset.signature=signature;select.replaceChildren();
  for(const b of buttons){const option=document.createElement('option');option.value=b.dataset[valueKey];
   const count=b.querySelector('.source-tab-count')?.textContent;
   option.textContent=valueKey==='source'?(b.dataset.name||'All sources')+(count?' ('+count+')':''):(option.value==='All'?'All '+(valueKey==='region'?'regions':'sectors'):b.textContent.trim());
   option.selected=(b.getAttribute('aria-selected')||b.getAttribute('aria-pressed'))==='true';select.append(option);
  }
 }
 function sync(){
  options(source,[...document.querySelectorAll('#news-source-tabs [data-source]')],'source');
  options(sector,[...document.querySelectorAll('#sector-filters [data-sector]')],'sector');
  options(region,[...document.querySelectorAll('#region-filters [data-region]')],'region');
  const historyActive=!document.getElementById('history-news-panel').hidden;
  host.hidden=historyActive;history.textContent=historyActive?'← Latest news':'◷ News History';
  const active=[source.value!=='all'?source.selectedOptions[0]?.textContent.replace(/ \(\d+\)$/,''):null,sector.value!=='All'?sector.value:null,region.value!=='All'?region.value:null].filter(Boolean);
  summary.textContent=historyActive?'Browse saved news history':active.length?'Viewing: '+active.join(' · '):'All publishers · All sectors · All regions';
  clear.hidden=historyActive||(!active.length&&!document.getElementById('search').value);
 }
 function clickValue(root,key,value){const b=[...document.querySelectorAll(root+' [data-'+key+']')].find(b=>b.dataset[key]===value);b?.click();sync();}
 source.onchange=()=>clickValue('#news-source-tabs','source',source.value);
 sector.onchange=()=>clickValue('#sector-filters','sector',sector.value);
 region.onchange=()=>clickValue('#region-filters','region',region.value);
 clear.onclick=()=>{document.getElementById('clear-news-filters').click();clickValue('#news-source-tabs','source','all');sync();};
 history.onclick=()=>{if(!document.getElementById('history-news-panel').hidden){clickValue('#news-source-tabs','source','all');}else document.getElementById('source-history').click();sync();};
 document.getElementById('search').addEventListener('input',sync);
 for(const id of ['news-source-tabs','sector-filters','region-filters'])new MutationObserver(sync).observe(document.getElementById(id),{childList:true,subtree:true,attributes:true,attributeFilter:['aria-selected','aria-pressed']});
 new MutationObserver(sync).observe(document.getElementById('history-news-panel'),{attributes:true,attributeFilter:['hidden']});
 sync();
 document.body.classList.add('news-filters-ready');
});

