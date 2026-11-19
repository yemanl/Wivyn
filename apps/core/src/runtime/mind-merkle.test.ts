import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMindStore,APPLIED_SCHEMA } from './mind-store.js';
import { rowParticipant } from './mind-rows.js';
import { mindLog,LOG_SCHEMA,KIND_SCHEMA } from '../modules/pulse/log.js';
test('incremental row Merkle roots equal full rebuild after validation, commit, rollback and reopen',async()=>{
 const root=await mkdtemp(join(tmpdir(),'wivyn-merkle-'));
 const schema=`CREATE TABLE objects(id TEXT PRIMARY KEY,value BLOB NOT NULL);${APPLIED_SCHEMA}`;
 let db=await openMindStore(join(root,'memory.sqlite'),[schema]);
 const journal=await openMindStore(join(root,'pulse.sqlite'),[LOG_SCHEMA,KIND_SCHEMA]);
 const tables={objects:{keys:['id'],columns:['id','value'],blobs:['value']}};
 let rows=await rowParticipant(db,'memory',tables,()=>1000);
 let log=mindLog(journal,()=>[rows.participant],()=>1000);
 try{
  const initial=log.commit({origin:'owner',kind:'owner_revise',summary:'Seed binary rows',ops:Array.from({length:100},(_,i)=>({module:'memory' as const,op:'objects',id:JSON.stringify([String(i)]),before:null,after:{id:String(i),value:Array.from({length:128},(_,n)=>(i+n)%256)}}))});
  const recorded=Buffer.from(db.prepare('SELECT digest FROM applied ORDER BY seq DESC LIMIT 1').get()!.digest as Uint8Array);
  assert.deepEqual(recorded,Buffer.from(rows.participant.digest()));
  const rejected=log.commit({origin:'owner',kind:'owner_revise',summary:'Invalid before',ops:[{module:'memory',op:'objects',id:'["0"]',before:null,after:{id:'0',value:[9]}}]});assert.equal(rejected.rejected.length,1);
  assert.deepEqual(Buffer.from(db.prepare('SELECT digest FROM applied ORDER BY seq DESC LIMIT 1').get()!.digest as Uint8Array),recorded);
  log.revert(initial.changesetId);
  assert.deepEqual(Buffer.from(db.prepare('SELECT digest FROM applied ORDER BY seq DESC LIMIT 1').get()!.digest as Uint8Array),Buffer.from(rows.participant.digest()));
  const last=Buffer.from(rows.participant.digest());db.close();db=await openMindStore(join(root,'memory.sqlite'),[schema]);rows=await rowParticipant(db,'memory',tables,()=>1000);log=mindLog(journal,()=>[rows.participant],()=>1000);log.replay();assert.deepEqual(Buffer.from(rows.participant.digest()),last);
 }finally{db.close();journal.close();await rm(root,{recursive:true,force:true});}
});

for (const name of ['memory','emotion','self','pulse'] as const) test(`${name} digest survives partial rejection, direct writes, failed application and restart`,async()=>{
 const root=await mkdtemp(join(tmpdir(),`wivyn-merkle-${name}-`));
 const schema=`CREATE TABLE objects(id TEXT PRIMARY KEY,value BLOB NOT NULL);${APPLIED_SCHEMA}`;
 let db=await openMindStore(join(root,'state.sqlite'),[schema]);
 const journal=await openMindStore(join(root,'journal.sqlite'),[LOG_SCHEMA,KIND_SCHEMA]);
 const tables={objects:{keys:['id'],columns:['id','value'],blobs:['value']}};
 let rows=await rowParticipant(db,name,tables,()=>1000);
 const log=mindLog(journal,()=>[rows.participant],()=>1000);
 const op=(id:string)=>({module:name,op:'objects',id:JSON.stringify([id]),before:null,after:{id,value:[1,2,3]}});
 const check=()=>assert.deepEqual(Buffer.from(db.prepare('SELECT digest FROM applied ORDER BY seq DESC LIMIT 1').get()!.digest as Uint8Array),Buffer.from(rows.participant.digest()));
 try{
  db.prepare('INSERT INTO objects VALUES (?,?)').run('direct',Buffer.from([7]));
  const committed=log.commit({origin:'owner',kind:'owner_revise',summary:'Partially accepted',ops:[op('one'),op('direct')]});
  assert.equal(committed.rejected.length,1);check();
  // Validation succeeds; failure is injected only after the log's durable commit.
  const validate=rows.participant.validate;
  rows.participant.validate=(ops,context)=>{
   const rejected=validate(ops,context);
   db.exec("CREATE TEMP TRIGGER fail_apply BEFORE INSERT ON objects WHEN new.id='fail' BEGIN SELECT RAISE(ABORT,'injected_apply_failure'); END");
   return rejected;
  };
  assert.throws(()=>log.commit({origin:'owner',kind:'owner_revise',summary:'Fail halfway through applying',ops:[op('two'),op('fail')]}),/injected_apply_failure/);
  assert.equal(db.prepare("SELECT 1 FROM objects WHERE id='two'").get(),undefined);check();
  db.exec('DROP TRIGGER fail_apply');rows.participant.validate=validate;
  log.replay();check();
  log.revert(committed.changesetId);check();
  log.commit({origin:'owner',kind:'owner_revise',summary:'No operations for participant',ops:[]});check();
  const before=Buffer.from(rows.participant.digest());
  db.close();db=await openMindStore(join(root,'state.sqlite'),[schema]);rows=await rowParticipant(db,name,tables,()=>1000);
  log.replay();assert.deepEqual(Buffer.from(rows.participant.digest()),before);
 }finally{await log.close();db.close();journal.close();await rm(root,{recursive:true,force:true});}
});
