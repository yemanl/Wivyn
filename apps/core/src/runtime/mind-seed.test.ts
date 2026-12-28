import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp,readFile,stat,rm,lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { seedChannelHome } from './seed.js';
import { MIND_DATABASES,PULSE_RUNTIME_TABLES,readMindSeed } from './mind-seed.js';
import { appliedThrough } from './mind-store.js';
import { defineModule,type ModuleContext } from './module.js';
import { openCore } from '../testing/core.js';

async function writer(root:string){
 const child=spawn(process.execPath,['--import','tsx','--conditions=development','apps/core/src/testing/mind-seed-writer.ts',root],{stdio:['ignore','ignore','pipe','ipc']});
 let errors='',next=0;child.stderr!.on('data',data=>{errors+=data;});
 await new Promise<void>((resolve,reject)=>{child.on('message',(message:{ready?:boolean})=>{if(message.ready)resolve();});child.once('error',reject);child.once('exit',(code,signal)=>reject(new Error(`${code}/${signal}: ${errors}`)));});
 const send=(type:string)=>new Promise<number>((resolve,reject)=>{
  const id=++next;
  const listener=(message:{id:number;sequence:number;error?:string})=>{if(message.id!==id)return;child.off('message',listener);if(message.error)reject(new Error(message.error));else resolve(message.sequence);};
  child.on('message',listener);child.send({type,id});
 });
 return {child,send,async kill(){if(child.exitCode!==null||child.signalCode!==null)return;await new Promise<void>(resolve=>{child.once('exit',()=>resolve());child.kill('SIGKILL');});},async crash(){const exit=new Promise<string|null>(resolve=>child.once('exit',(_code,signal)=>resolve(signal)));child.send({type:'crash',id:++next});assert.equal(await exit,'SIGKILL');}};
}
function inspect(path:string){const db=new DatabaseSync(path,{readOnly:true});try{return {seq:appliedThrough(db),schemaVersion:Number(db.prepare('PRAGMA user_version').get()!.user_version),integrity:db.prepare('PRAGMA integrity_check').get()!.integrity_check};}finally{db.close();}}
const database=(root:string,name:string)=>join(root,'data/modules',name,`${name}.sqlite`);
async function fileState(source:string){
 return Object.fromEntries(await Promise.all(MIND_DATABASES.flatMap(name=>['','-wal'].map(async suffix=>{
  const path=database(source,name)+suffix;const info=await stat(path);return [`${name}${suffix}`,{hash:createHash('sha256').update(await readFile(path)).digest('hex'),mtime:info.mtimeMs}];
 }))));
}
async function reopened(root:string){let ctx!:ModuleContext;const core=await openCore(root,{env:{},now:()=>1000,extra:[defineModule(c=>({name:'fixture-seed-open',start(){ctx=c;}}))]});await ctx.use('pulse').whenReady();return {core,ctx};}

test('ordered read-only mind exports converge after live writes, clear runtime, retain target backups and blank the mind',async()=>{
 const root=await mkdtemp(join(tmpdir(),'wivyn-mind-seed-')),source=join(root,'source'),target=join(root,'target');
 const w=await writer(source);
 const options={sourceHome:join(source,'home'),sourceDataDirectory:join(source,'data'),targetHome:join(target,'home'),targetDataDirectory:join(target,'data'),userHome:join(root,'user')};
 try{
  const prior=await reopened(target);await prior.ctx.use('pulse').commit({origin:'owner',kind:'owner_revise',summary:'Prior target mind',ops:[]});await prior.core.close();
  await w.send('start');
  const order:string[]=[],sequences:number[]=[];
  const result=await seedChannelHome({...options,afterMindExport:async name=>{order.push(name);sequences.push(await w.send('tick'));}});
  assert.deepEqual(order,MIND_DATABASES);assert.ok(sequences.at(-1)!>sequences[0]!);
  assert.ok(result.mindManifest.databases.memory!.appliedSeq<result.mindManifest.logSeq);
  for(const name of MIND_DATABASES){
   const metadata=result.mindManifest.databases[name]!;const snapshot=inspect(database(target,name));assert.equal(snapshot.seq,metadata.appliedSeq);assert.equal(snapshot.schemaVersion,metadata.schemaVersion);assert.equal(snapshot.integrity,'ok');
   await lstat(join(result.mindBackup,`${name}.sqlite`));
  }
  const imported=new DatabaseSync(database(target,'pulse'));
  for(const name of PULSE_RUNTIME_TABLES)if(imported.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(name))assert.equal(imported.prepare(`SELECT count(*) AS n FROM ${name}`).get()!.n,0,name);
  imported.close();
  const opened=await reopened(target);
  try{
   const applied=Object.fromEntries(MIND_DATABASES.map(name=>[name,inspect(database(target,name)).seq]));
   assert.deepEqual(new Set(Object.values(applied)),new Set([result.mindManifest.logSeq]));
   const db=new DatabaseSync(database(target,'pulse'));assert.equal(db.prepare('SELECT count(*) AS n FROM workspace').get()!.n,0);assert.equal(db.prepare("SELECT count(*) AS n FROM events WHERE kind='tamper'").get()!.n,0);db.close();
   console.log(JSON.stringify({liveExportApplied:result.mindManifest.databases,logSeq:result.mindManifest.logSeq,nightlyApplied:applied,realModelRequests:0}));
  }finally{await opened.core.close();}
  const blank=await seedChannelHome({...options,blank:true,afterMindExport(){assert.fail('blank must not export');}});
  assert.equal(blank.mindManifest.blank,true);assert.deepEqual(blank.mindManifest.databases,{});
  for(const name of MIND_DATABASES){await assert.rejects(lstat(database(target,name)),{code:'ENOENT'});await lstat(join(blank.mindBackup,`${name}.sqlite`));}
  const newborn=await reopened(target);
  try{const memory=new DatabaseSync(database(target,'memory')),pulse=new DatabaseSync(database(target,'pulse'));assert.equal(memory.prepare('SELECT count(*) AS n FROM memory_facts').get()!.n,0);assert.equal(pulse.prepare('SELECT count(*) AS n FROM changesets').get()!.n,0);memory.close();pulse.close();}finally{await newborn.core.close();}
  assert.equal((await readMindSeed(join(target,'data')))!.blank,true);
  await assert.rejects(seedChannelHome({...options,targetDataDirectory:join(source,'data')}),/channel_path_conflict/);
 }finally{await w.kill();await rm(root,{recursive:true,force:true});}
});

test('SIGKILL then export preserves all source main/WAL hashes and mtimes, and source and target reopen intact at the same log',async()=>{
 const root=await mkdtemp(join(tmpdir(),'wivyn-mind-seed-crash-')),source=join(root,'source'),target=join(root,'target'),w=await writer(source);
 try{
  await w.crash();
  const before=await fileState(source);
  const result=await seedChannelHome({sourceHome:join(source,'home'),sourceDataDirectory:join(source,'data'),targetHome:join(target,'home'),targetDataDirectory:join(target,'data'),userHome:join(root,'user')});
  assert.deepEqual(await fileState(source),before);
  const reopenedSource=await reopened(source),reopenedTarget=await reopened(target);
  try{
   const sourceApplied=Object.fromEntries(MIND_DATABASES.map(name=>[name,inspect(database(source,name))]));
   const targetApplied=Object.fromEntries(MIND_DATABASES.map(name=>[name,inspect(database(target,name))]));
   for(const state of [...Object.values(sourceApplied),...Object.values(targetApplied)]){assert.equal(state.integrity,'ok');assert.equal(state.seq,result.mindManifest.logSeq);}
   for(const path of [source,target]){const db=new DatabaseSync(database(path,'pulse'));assert.equal(db.prepare('SELECT max(seq) AS seq FROM changesets').get()!.seq,result.mindManifest.logSeq);assert.equal(db.prepare("SELECT count(*) AS n FROM events WHERE kind='tamper'").get()!.n,0);if(path===target)assert.equal(db.prepare('SELECT count(*) AS n FROM workspace').get()!.n,0);db.close();}
   console.log(JSON.stringify({crashSourceUnchanged:true,mainAndWalFiles:8,logSeq:result.mindManifest.logSeq,sourceApplied,targetApplied,realModelRequests:0}));
  }finally{await reopenedSource.core.close();await reopenedTarget.core.close();}
 }finally{await w.kill();await rm(root,{recursive:true,force:true});}
});
