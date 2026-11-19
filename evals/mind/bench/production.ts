import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { cpus, totalmem, release, platform, arch } from 'node:os';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { performance } from 'node:perf_hooks';
import { openMemoryStore, memoryTables } from '../../../apps/core/src/modules/memory/store.js';
import { nodeRow } from '../../../apps/core/src/testing/memory-node.js';
import { openCore } from '../../../apps/core/src/testing/core.js';
import { defineModule, type ModuleContext } from '../../../apps/core/src/runtime/module.js';
import type { InputContribution } from '../../../apps/core/src/modules/conversations/input.js';
import type { MemoryApi } from '../../../apps/core/src/modules/memory/types.js';
import { random, topics } from './activation.js';
const root = await mkdtemp(join(tmpdir(), 'wivyn-production-bench-'));
const now = 1794672000000;
try {
  const store = await openMemoryStore(join(root, 'data/modules/memory'), () => now);
  const rng = random(140);
  const columns = memoryTables.nodes.columns;
  const insert = store.db.prepare(`INSERT INTO nodes(${columns.join(',')}) VALUES (${columns.map(()=>'?').join(',')})`);
  const edge = store.db.prepare("INSERT OR IGNORE INTO edges VALUES (?,?,'relates_to',?,?)");
  const trigger = store.db.prepare('INSERT INTO triggers VALUES (?,?)');
  store.db.exec('BEGIN');
  for (let id = 0; id < 10000; id++) {
    const [english,chinese] = topics[id % topics.length]!;
    const row = nodeRow(String(id), { title:`Case ${id}: ${english}`, when_to_recall:`When discussing ${english} or ${chinese}, recall experiment ${id}.`, content:`I worked on ${english}; I recorded ${chinese} details for case ${id}, with a result and an unresolved question. ` + `I revisited variant ${Math.floor(rng()*10000)} after ${Math.floor(rng()*90)} days. `.repeat(4), valence:rng()*2-1, arousal:rng()*2-1, salience:rng(), created_at:now-(60+rng()*90*86400)*1000, access_count:8+Math.floor(rng()*100), scope:`/synthetic/${id%32}` });
    insert.run(...columns.map(k=>row[k as keyof typeof row] as string|number|null));
    trigger.run(`anchor-${id}!`,String(id));trigger.run(chinese,String(id));
  }
  for(let id=0;id<10000;id++)for(let j=0;j<8;j++)edge.run(String(id),String(rng()<0.2?Math.floor(rng()*100):Math.floor(rng()*10000)),0.25+rng()*0.75,now);
  store.db.exec('COMMIT');
  const edges=Number(store.db.prepare('SELECT count(*) AS n FROM edges').get()!.n);
  store.close();
  let ctx!:ModuleContext;
  let memory!: MemoryApi;
  let input!: InputContribution;
  const inner=process.argv.includes('--inner');
  const core = await openCore(root,{now:()=>now,extra:[defineModule(context=>({name:'fixture-benchmark',start(){ctx=context;memory=ctx.use('memory');input=ctx.contributions('conversations.input').at(-1)!;}}))]});
  try {
    const conversationId=await core.root();
    if(process.argv.includes('--owner-state'))await ctx.use('pulse').commit({origin:'owner',kind:'owner_revise',summary:'Synthetic owner-state benchmark',ops:[ctx.use('self').proposeOwnerState({energy:-1,load:2,mode:'delivering',note:'Synthetic note'},{conversationId,requestId:'synthetic-state'},now)]});
    const injectionDb=inner?new DatabaseSync(join(root,'data/modules/pulse/pulse.sqlite')):null;
    const samples:number[]=[];
    let returned=0;
    for(let i=-100;i<500;i++){
      const at=i+100;
      const [english,chinese]=topics[at%topics.length]!;
      const text=`${at%2?english:chinese} anchor-${at%10000}!`;
      if(inner)injectionDb!.exec('DELETE FROM injections');
      const start=performance.now();
      const result=inner?await input({conversationId,requestId:`benchmark-${at}`,message:text,files:[],cwd:`/synthetic/${at%32}`}):memory.activate({text,cwd:`/synthetic/${at%32}`,mood:{valence:0,arousal:0,dominance:0},concerns:[],exclude:new Set(),now});
      const elapsed=performance.now()-start;
      if(i>=0){samples.push(elapsed);returned+=Array.isArray(result)?result.length:(result as ReturnType<MemoryApi['activate']>).focus.length;}
    }
    samples.sort((a,b)=>a-b);
    injectionDb?.close();
    const result={ownerState:process.argv.includes('--owner-state'),mode:inner?'complete pulse input contribution, warm core, fresh conversation state':'activation',machine:{cpu:cpus()[0]!.model,cores:cpus().length,ram:totalmem(),platform:platform(),release:release(),arch:arch(),node:process.version},nodes:10000,edges,seed:140,warmup:100,samples:500,cache:'warm application and filesystem; generated isolated store reopened through core',p50:samples[249],p95:samples[474],...(inner?{contributionsReturned:returned}:{focusReturned:returned}),prototypeP95:1.179,target:inner?15:5};
    const output=process.argv[2]??'/tmp/wivyn-activation-production.json';
    await writeFile(output,JSON.stringify(result,null,2)+'\n');
    console.log(JSON.stringify(result,null,2));
    if(result.p95!>=result.target)process.exitCode=1;
  } finally {await core.close();}
}finally{await rm(root,{recursive:true,force:true});}
