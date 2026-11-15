import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMindStore } from './mind-store.js';
import { rowParticipant } from './mind-rows.js';
import { MEMORY_SCHEMA,memoryTables,openMemoryStore } from '../modules/memory/store.js';
import { memoryEncoding } from '../modules/memory/encoding.js';
import { LOG_SCHEMA,mindLog } from '../modules/pulse/log.js';
test('historical rows survive column removal, cold replay and compensation while new writes reject removed columns',async()=>{
 const root=await mkdtemp(join(tmpdir(),'wivyn-removed-column-'));
 const journal=await openMindStore(join(root,'pulse.sqlite'),[LOG_SCHEMA]);
 const path=join(root,'memory/memory.sqlite');
 try{
  const old=await openMindStore(path,[MEMORY_SCHEMA,'CREATE TABLE evidence_order(conversation_id TEXT,request_id TEXT,entry INTEGER,PRIMARY KEY(conversation_id,request_id));']);
  const participant=(await rowParticipant(old,'memory',{...memoryTables,tombstones:{keys:['id'],columns:['id','scope','spans','simhash','created_at']}},()=>1000)).participant;
  const row={id:'historical',scope:'turns',spans:'[["synthetic","old"]]',simhash:null,created_at:1000};
  const record=mindLog(journal,()=>[participant],()=>1000).commit({origin:'owner',summary:'Synthetic historical barrier',ops:[{module:'memory',op:'tombstones',id:'["historical"]',before:null,after:row}]});
  old.close();for(const suffix of ['','-wal','-shm'])await rm(path+suffix,{force:true});
  const current=await openMemoryStore(join(root,'memory'),()=>1000);
  try{
   const log=mindLog(journal,()=>[current.participant],()=>1000);log.replay();
   assert.ok(memoryEncoding(current).blocked([{conversationId:'synthetic',requestId:'old'}]));
   assert.equal(Object.hasOwn(current.db.prepare('SELECT * FROM tombstones').get()!,'simhash'),false);
   assert.deepEqual(log.revert(record.changesetId).skipped,[]);
   assert.equal(current.db.prepare('SELECT count(*) AS n FROM tombstones').get()!.n,0);
   const rejected=log.commit({origin:'owner',summary:'Reject removed schema field',ops:[{module:'memory',op:'tombstones',id:'["new"]',before:null,after:{...row,id:'new'}}]});
   assert.equal(rejected.rejected[0]!.reason,'invalid_row_columns');
  }finally{current.close();}
 }finally{journal.close();await rm(root,{recursive:true,force:true});}
});
