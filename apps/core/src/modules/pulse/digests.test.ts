import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn,execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { defineModule,type ModuleContext } from '../../runtime/module.js';
import { openCore } from '../../testing/core.js';
import { memoryOp } from '../memory/store.js';
import { nodeRow } from '../../testing/memory-node.js';

test('sqlite3 truth edits are visible before sleep and at startup, deduplicated and never repaired',async()=>{
 const root=await mkdtemp(join(tmpdir(),'wivyn-digest-tamper-'));let now=1000,ctx!:ModuleContext;
 const options={env:{},now:()=>now,extra:[defineModule(c=>({name:'fixture-digest',start(){ctx=c;}}))]};
 let core=await openCore(root,options);
 const path=(name:string)=>join(root,`data/modules/${name}/${name}.sqlite`);
 try{
  await ctx.use('pulse').commit({origin:'owner',summary:'Synthetic truth',ops:[memoryOp('nodes',nodeRow('a')),memoryOp('nodes',nodeRow('b')),memoryOp('edges',{src:'a',dst:'b',kind:'relates_to',weight:0.4,updated_at:now}),{module:'pulse',op:'curiosities',id:'["curious"]',before:null,after:{id:'curious',question:'Original question',origin_conversation:null,origin_request:null,intensity:0.2,status:'open',exploration:null,created_at:now,updated_at:now}}]});
  for(const [name,sql]of [['memory',"UPDATE edges SET weight=0.7"],['emotion','UPDATE mood SET valence=0.1'],['self',"UPDATE relationship SET summary='Outside edit'"],['pulse',"UPDATE curiosities SET question='Outside question'"]])execFileSync('sqlite3',[path(name!),sql!]);
  await core.close();core=await openCore(root,options);
  const db=new DatabaseSync(path('pulse'));
  const events=()=>db.prepare("SELECT detail FROM events WHERE kind='tamper'").all();
  assert.equal(events().length,4);assert.deepEqual(new Set(events().map(row=>JSON.parse(String(row.detail)).module)),new Set(['memory','emotion','self','pulse']));
  await core.close();core=await openCore(root,options);assert.equal(events().length,4);
  ctx.use('models').complete=async()=>'{"concerns":[],"curiosity":null,"presence":null}';now+=86400000;await ctx.use('pulse').drainDue();assert.equal(events().length,4);
  const memory=new DatabaseSync(path('memory'));assert.equal(memory.prepare('SELECT weight FROM edges').get()!.weight,0.7);memory.close();
  execFileSync('sqlite3',[path('emotion'),'UPDATE mood SET valence=0.2']);
  now+=86400000;await ctx.use('pulse').drainDue();assert.equal(events().length,5);
  // A derived cue edit is intentionally outside the truth digest.
  execFileSync('sqlite3',[path('memory'),"INSERT INTO cue_embeddings VALUES ('a','synthetic',1,X'00000000',X'00')"]);
  now+=86400000;await ctx.use('pulse').drainDue();assert.equal(events().length,5);db.close();
 }finally{await core.close();await rm(root,{recursive:true,force:true});}
});

test('crash replay converges without digest false positives and runtime edits remain excluded',async()=>{
 const root=await mkdtemp(join(tmpdir(),'wivyn-digest-replay-'));
 try{
  await new Promise<void>((resolve,reject)=>{const child=spawn(process.execPath,['--import','tsx','--conditions=development','apps/core/src/testing/digest-crash.ts',root],{stdio:['ignore','ignore','pipe']});let errors='';child.stderr.on('data',data=>{errors+=data;});child.on('error',reject);child.on('exit',(code,signal)=>signal==='SIGKILL'?resolve():reject(new Error(`${code}: ${errors}`)));});
  for(let restart=0;restart<2;restart++){
   let ctx!:ModuleContext;const core=await openCore(root,{env:{},now:()=>1000,extra:[defineModule(c=>({name:'fixture-replay-observer',start(){ctx=c;}}))]});
   try{
    const db=new DatabaseSync(join(root,'data/modules/pulse/pulse.sqlite'));
    assert.equal(db.prepare("SELECT count(*) AS n FROM events WHERE kind='tamper'").get()!.n,0);
    assert.equal(ctx.use('memory').nodes(['crash-tail']).length,1);
    assert.deepEqual(new Set(ctx.contributions('pulse.participant').map(p=>p.appliedThrough())),new Set([2]));
    db.prepare("INSERT OR REPLACE INTO workspace VALUES ('runtime','Synthetic scene',1000)").run();
    db.prepare("INSERT OR REPLACE INTO injections VALUES ('runtime','request','[]',0,'{}',1000,0,0,'')").run();
    for(const p of ctx.contributions('pulse.participant'))assert.equal(await p.checkDigest?.(),null);db.close();
   }finally{await core.close();}
  }
 }finally{await rm(root,{recursive:true,force:true});}
});
