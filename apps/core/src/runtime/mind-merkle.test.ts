import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMindStore,APPLIED_SCHEMA } from './mind-store.js';
import { rowParticipant } from './mind-rows.js';
import { mindLog,LOG_SCHEMA } from '../modules/pulse/log.js';
test('incremental row Merkle roots equal full rebuild after validation, commit, rollback and reopen',async()=>{
 const root=await mkdtemp(join(tmpdir(),'wivyn-merkle-'));
 const schema=`CREATE TABLE objects(id TEXT PRIMARY KEY,value BLOB NOT NULL);${APPLIED_SCHEMA}`;
 let db=await openMindStore(join(root,'memory.sqlite'),[schema]);
 const journal=await openMindStore(join(root,'pulse.sqlite'),[LOG_SCHEMA]);
 const tables={objects:{keys:['id'],columns:['id','value'],blobs:['value']}};
 let rows=rowParticipant(db,'memory',tables,()=>1000,()=>{},true);
 let log=mindLog(journal,()=>[rows.participant],()=>1000);
 try{
  const initial=log.commit({origin:'owner',summary:'Seed binary rows',ops:Array.from({length:100},(_,i)=>({module:'memory' as const,op:'objects',id:JSON.stringify([String(i)]),before:null,after:{id:String(i),value:Array.from({length:128},(_,n)=>(i+n)%256)}}))});
  const recorded=Buffer.from(db.prepare('SELECT digest FROM applied ORDER BY seq DESC LIMIT 1').get()!.digest as Uint8Array);
  assert.deepEqual(recorded,Buffer.from(rows.participant.digest()));
  const rejected=log.commit({origin:'owner',summary:'Invalid before',ops:[{module:'memory',op:'objects',id:'["0"]',before:null,after:{id:'0',value:[9]}}]});assert.equal(rejected.rejected.length,1);
  assert.deepEqual(Buffer.from(db.prepare('SELECT digest FROM applied ORDER BY seq DESC LIMIT 1').get()!.digest as Uint8Array),recorded);
  log.revert(initial.changesetId);
  assert.deepEqual(Buffer.from(db.prepare('SELECT digest FROM applied ORDER BY seq DESC LIMIT 1').get()!.digest as Uint8Array),Buffer.from(rows.participant.digest()));
  const last=Buffer.from(rows.participant.digest());db.close();db=await openMindStore(join(root,'memory.sqlite'),[schema]);rows=rowParticipant(db,'memory',tables,()=>1000,()=>{},true);log=mindLog(journal,()=>[rows.participant],()=>1000);log.replay();assert.deepEqual(Buffer.from(rows.participant.digest()),last);
 }finally{db.close();journal.close();await rm(root,{recursive:true,force:true});}
});
