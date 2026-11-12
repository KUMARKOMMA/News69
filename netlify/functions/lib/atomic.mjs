import { randomUUID } from 'node:crypto';
import { getStore } from '@netlify/blobs';
const store = getStore({name:'news69-primary',consistency:'strong'});
export function atomicUpdater(backend) {
  return async (key, fallback, change) => {
    for(let attempt=0;attempt<12;attempt++) {
      const old=await backend.getWithMetadata(key,{type:'json'});
      const value=structuredClone(old?.data ?? fallback);
      const result=change(value);
      if(Buffer.byteLength(JSON.stringify(value))>4_800_000) throw new Error('Storage record exceeds safe size');
      const write=await backend.setJSON(key,value,old?{onlyIfMatch:old.etag}:{onlyIfNew:true});
      if(write.modified)return result;
    }
    throw Object.assign(new Error('Settings changed concurrently. Please retry.'),{status:409});
  };
}
export const mutateJSON=atomicUpdater(store);
export async function lease(key,seconds=90) {
  const token=randomUUID();
  const ok=await mutateJSON(key,{},value=>{if(value.until>Date.now())return false;value.token=token;value.until=Date.now()+seconds*1000;return true;});
  return ok?async()=>mutateJSON(key,{},value=>{if(value.token===token)value.until=0;}):null;
}
