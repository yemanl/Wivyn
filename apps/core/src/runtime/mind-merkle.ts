import type { DatabaseSync } from 'node:sqlite';
import { setImmediate } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import { canonical } from './mind-store.js';
import type { RowTable } from './mind-rows.js';
const BUCKETS=4096;
export function rowMerkle(db:DatabaseSync,tables:Record<string,RowTable>){
 const format=Buffer.from(`merkle-v4:${createHash('sha256').update(canonical(Object.fromEntries(Object.entries(tables).map(([name,config])=>[name,{keys:config.keys,columns:config.columns}])))).digest('hex')}:`);
 const buckets=Array.from({length:BUCKETS},()=>new Map<string,Uint8Array>());
 const tree:Uint8Array[]=Array.from({length:BUCKETS*2},()=>new Uint8Array(32));
 const columns=Object.fromEntries(Object.entries(tables).map(([table,config])=>[table,[...config.columns].sort((a,b)=>a.localeCompare(b,'en')).map(key=>({key,prefix:JSON.stringify(key)+':'}))]));
 const identity=(table:string,row:Record<string,unknown>)=>JSON.stringify([table,tables[table]!.keys.map(key=>row[key])]);
 const rowHash=(table:string,row:Record<string,unknown>)=>createHash('sha256').update('{'+columns[table]!.map(({key,prefix})=>prefix+canonical(row[key])).join(',')+'}').digest();
 const bucket=(key:string)=>createHash('sha256').update(key).digest().readUInt16BE(0)%BUCKETS;
 const pair=(left:Uint8Array,right:Uint8Array)=>createHash('sha256').update(left).update(right).digest();
 const leaf=(index:number)=>{
  const digest=createHash('sha256');
  for(const [key,value]of [...buckets[index]!].sort(([a],[b])=>a.localeCompare(b,'en'))){
   const bytes=Buffer.from(key),size=Buffer.allocUnsafe(4);size.writeUInt32BE(bytes.length);digest.update(size).update(bytes).update(value);
  }
  return digest.digest();
 };
 function ancestors(index:number){for(let at=(BUCKETS+index)>>1;at;at>>=1)tree[at]=pair(tree[at*2]!,tree[at*2+1]!);}
 function set(table:string,row:Record<string,unknown>,exists:boolean){
  const key=identity(table,row),index=bucket(key);
  if(exists)buckets[index]!.set(key,rowHash(table,row));else buckets[index]!.delete(key);
  tree[BUCKETS+index]=leaf(index);ancestors(index);
 }
 function rebuild(){
  for(const entries of buckets)entries.clear();
  for(const [table]of Object.entries(tables))for(const row of db.prepare(`SELECT * FROM ${table}`).iterate()){
   const key=identity(table,row);buckets[bucket(key)]!.set(key,rowHash(table,row));
  }
  for(let i=0;i<BUCKETS;i++)tree[BUCKETS+i]=leaf(i);
  for(let i=BUCKETS-1;i;i--)tree[i]=pair(tree[i*2]!,tree[i*2+1]!);
  return digest();
 }
 function digest(){return Buffer.concat([format,tree[1]!]);}
 async function rebuildAsync(){
  for(const entries of buckets)entries.clear();
  let started=performance.now();
  for(const [table]of Object.entries(tables))for(const row of db.prepare(`SELECT * FROM ${table}`).iterate()){
   const key=identity(table,row);buckets[bucket(key)]!.set(key,rowHash(table,row));
   if(performance.now()-started>=4){await setImmediate();started=performance.now();}
  }
  for(let i=0;i<BUCKETS;i++){
   tree[BUCKETS+i]=leaf(i);
   if(performance.now()-started>=4){await setImmediate();started=performance.now();}
  }
  for(let i=BUCKETS-1;i;i--){
   tree[i]=pair(tree[i*2]!,tree[i*2+1]!);
   if(performance.now()-started>=4){await setImmediate();started=performance.now();}
  }
  return digest();
 }
 return {set,rebuild,rebuildAsync,digest};
}
