import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { mkdtemp,readFile,stat,rm,readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

test('read-only VACUUM after SIGKILL preserves truth and WAL but rebuilds source SHM, blocking zero-write mind seed',async()=>{
 const root=await mkdtemp(join(tmpdir(),'wivyn-seed-crashed-wal-')),source=join(root,'source.sqlite');
 try{
  await new Promise<void>((resolve,reject)=>{
   const writer=spawn(process.execPath,['--input-type=module','-e',`import {DatabaseSync} from 'node:sqlite';const db=new DatabaseSync(process.argv[1]);db.exec('PRAGMA journal_mode=WAL;CREATE TABLE truth(id INTEGER);INSERT INTO truth VALUES(1);');process.kill(process.pid,'SIGKILL');`,source],{stdio:['ignore','ignore','pipe']});
   let errors='';writer.stderr.on('data',data=>{errors+=data;});writer.on('error',reject);writer.on('exit',(code,signal)=>signal==='SIGKILL'?resolve():reject(new Error(`${code}: ${errors}`)));
  });
  const capture=async()=>Object.fromEntries(await Promise.all((await readdir(root)).filter(name=>name.startsWith('source')).map(async name=>[name,{hash:createHash('sha256').update(await readFile(join(root,name))).digest('hex'),mtime:(await stat(join(root,name))).mtimeMs}])));
  const before=await capture(),reader=new DatabaseSync(source,{readOnly:true}),started=performance.now();
  try{reader.exec(`VACUUM INTO '${join(root,'export.sqlite').replaceAll("'","''")}'`);}finally{reader.close();}
  const elapsed=performance.now()-started,after=await capture();
  assert.deepEqual(after['source.sqlite'],before['source.sqlite']);assert.deepEqual(after['source.sqlite-wal'],before['source.sqlite-wal']);
  assert.notEqual(after['source.sqlite-shm']!.hash,before['source.sqlite-shm']!.hash);
  const exported=new DatabaseSync(join(root,'export.sqlite'),{readOnly:true});
  try{assert.equal(exported.prepare('SELECT count(*) AS n FROM truth').get()!.n,1);assert.equal(exported.prepare('PRAGMA integrity_check').get()!.integrity_check,'ok');}finally{exported.close();}
  console.log(JSON.stringify({crashedWalVacuumMs:elapsed,sourceTruthUnchanged:true,sourceWalUnchanged:true,sourceShmUnchanged:false}));
 }finally{await rm(root,{recursive:true,force:true});}
});
