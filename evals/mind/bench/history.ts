import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir, cpus, release } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { INJECTIONS_SCHEMA, WINDOW_VERSIONS_SCHEMA, WINDOW_VERSIONS_NULLABLE_SCHEMA } from '../../../apps/core/src/modules/pulse/input.js';
import { injectionHistory } from '../../../apps/core/src/modules/pulse/injection-history.js';
import { TriggerIndex } from '../../../apps/core/src/modules/memory/lexical.js';
const root=await mkdtemp(join(tmpdir(),'wivyn-history-bench-'));
const median=(values:number[])=>values.sort((a,b)=>a-b)[Math.ceil(values.length/2)-1]!;
const results=[];
try {
 for(const size of [20,2000]) {
  const db=new DatabaseSync(join(root,`${size}.sqlite`));db.exec(INJECTIONS_SCHEMA+WINDOW_VERSIONS_SCHEMA+WINDOW_VERSIONS_NULLABLE_SCHEMA);
  const history=injectionHistory(db),put=db.prepare('INSERT INTO injections (conversation_id,request_id,node_ids,tokens,mood,created_at,epoch,mood_written,content) VALUES (?,?,?,?,?,?,?,?,?)');
  for(let i=0;i<size;i++)put.run('synthetic',String(i),JSON.stringify([`node-${i%64}`]),20,'{}',i,0,0,`<window id="b" at="${i}">Synthetic scene</window>\nOwner state: even`);
  const values=[];
  for(let i=0;i<600;i++){const start=performance.now();history.read('synthetic',0);const ms=performance.now()-start;if(i>=100)values.push(ms);}
  results.push({turns:size,samples:values.length,p50Ms:median(values)});db.close();
 }
 const index=new TriggerIndex();for(let i=0;i<10000;i++)index.update(`synthetic-trigger-${i}`,String(i),true,i);
 const start=performance.now();index.build();const rebuildMs=performance.now()-start;
 await writeFile(process.argv[2]??'/tmp/wivyn-history.json',JSON.stringify({issue:'WIVYN-193',realModelRequests:0,machine:{cpu:cpus()[0]?.model,release:release(),node:process.version},history:results,triggerRebuild:{terms:10000,ms:rebuildMs}},null,2)+'\n');
} finally {await rm(root,{recursive:true,force:true});}
