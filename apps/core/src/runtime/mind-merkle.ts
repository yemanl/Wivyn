import type { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { canonical,hash } from './mind-store.js';
import type { RowTable } from './mind-rows.js';
const BUCKETS=4096;
export function rowMerkle(db:DatabaseSync,tables:Record<string,RowTable>){
 const buckets=Array.from({length:BUCKETS},()=>new Map<string,Uint8Array>());
 const tree:Uint8Array[]=Array.from({length:BUCKETS*2},()=>new Uint8Array(32));
 const identity=(table:string,row:Record<string,unknown>)=>canonical([table,tables[table]!.keys.map(key=>row[key])]);
 const bucket=(key:string)=>createHash('sha256').update(key).digest().readUInt16BE(0)%BUCKETS;
 const leaf=(index:number)=>hash([...buckets[index]!].sort(([a],[b])=>a.localeCompare(b,'en')));
 function ancestors(index:number){for(let at=(BUCKETS+index)>>1;at;at>>=1)tree[at]=hash([tree[at*2],tree[at*2+1]]);}
 function set(table:string,row:Record<string,unknown>,exists:boolean){
  const key=identity(table,row),index=bucket(key);
  if(exists)buckets[index]!.set(key,hash(row));else buckets[index]!.delete(key);
  tree[BUCKETS+index]=leaf(index);ancestors(index);
 }
 function rebuild(){
  for(const entries of buckets)entries.clear();
  for(const [table]of Object.entries(tables))for(const row of db.prepare(`SELECT * FROM ${table}`).iterate()){
   const key=identity(table,row);buckets[bucket(key)]!.set(key,hash(row));
  }
  for(let i=0;i<BUCKETS;i++)tree[BUCKETS+i]=leaf(i);
  for(let i=BUCKETS-1;i;i--)tree[i]=hash([tree[i*2],tree[i*2+1]]);
  return digest();
 }
 function digest(){return Buffer.concat([Buffer.from('merkle-v1:'),tree[1]!]);}
 rebuild();
 return {set,rebuild,digest};
}
