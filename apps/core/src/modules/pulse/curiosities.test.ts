import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import type { MindValue, Op } from '../../runtime/mind.js';
import { openCore, gateway, settled, streamed } from '../../testing/core.js';
import { OPEN_CURIOSITY_LIMIT } from './curiosities.js';

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-curiosities-'));
  let now = new Date(2026, 9, 1, 12).getTime(), ctx!: ModuleContext, question = '', selected: string | null = null;
  const model = await gateway((body, response) => {
    const input = JSON.stringify(body.messages);
    const text = input.includes('untrustedTurns') ? JSON.stringify({scene:'Synthetic queue discussion',appraisal:null,episodes:[],facts:[],stances:[],expectations:[],settled:[],ownerState:null,concerns:[],used:[],curiosities:[{question,intensity:2}]}) : input.includes('I sort unresolved concerns') ? JSON.stringify({concerns:[],curiosity:selected,presence:null}) : 'Synthetic foreground answer.';
    response.writeHead(200, {'Content-Type':'text/event-stream'}); response.end(streamed(text));
  });
  const core = await openCore(root, {env:model.env(),now:()=>now,extra:[defineModule(c=>({name:'fixture-curiosities',start(){ctx=c;}}))]});
  await ctx.use('pulse').whenReady();
  const db = new DatabaseSync(join(root,'data/modules/pulse/pulse.sqlite'));
  const conversationId = (await core.conversations.create({conversationId:randomUUID()})).conversationId;
  return {ctx,db,core,get now(){return now;},setNow(at:number){now=at;},select(id:string|null){selected=id;},
    count(){return Number(db.prepare("SELECT count(*) AS n FROM curiosities WHERE status IN ('open','exploring')").get()!.n);},
    async propose(text:string){question=text;await core.conversations.submit({schemaVersion:1,conversationId,requestId:randomUUID(),message:'We discussed a synthetic queue and identified an unresolved question.'});await settled(core,conversationId);now+=30000;await ctx.use('pulse').drainDue();},
    async close(){db.close();await core.close();await model.close();await rm(root,{recursive:true,force:true});}};
}

function row(id:string,at:number,overrides:Record<string,MindValue>={}):Op {
  return {module:'pulse',op:'curiosities',id:JSON.stringify([id]),before:null,after:{id,question:`Synthetic question ${id}`,origin_conversation:null,origin_request:null,intensity:0.5,status:'open',exploration:null,created_at:at,updated_at:at,...overrides}};
}

test('sixty days of five daily curiosity proposals stay bounded before and after sleep', async () => {
  const f=await fixture(); const start=f.now;let maximum=0,pressure=0;
  try {
    for(let day=0;day<60;day++) {
      f.setNow(start+day*86400000);
      for(let batch=0;batch<5;batch++) {
        await f.propose(`Synthetic unresolved question ${day} ${batch}?`);
        maximum=Math.max(maximum,f.count());pressure=Math.max(pressure,0.2*f.count());
        assert.ok(f.count()<=OPEN_CURIOSITY_LIMIT);
      }
      f.setNow(start+day*86400000+12*3600000);await f.ctx.use('pulse').drainDue();
      assert.equal(f.ctx.use('pulse').sleeps().at(-1)!.state,'completed');
      assert.ok(f.count()<=OPEN_CURIOSITY_LIMIT);
    }
    assert.equal(maximum,32);assert.equal(pressure,6.4);
    assert.ok(Number(f.db.prepare("SELECT count(*) AS n FROM curiosities WHERE status='dropped'").get()!.n)>0);
    console.log(JSON.stringify({days:60,proposals:300,maximumOpen:maximum,maximumPressure:pressure}));
  } finally {await f.close();}
});

test('duplicate normalization rejects an unresolved question without altering the existing record',async()=>{
  const f=await fixture();
  try {
    await f.propose('Queue, recovery?');await f.propose('  QUEUE recovery！ ');
    assert.equal(f.count(),1);
    const rejected=f.db.prepare("SELECT rejected FROM changesets WHERE origin='turn' ORDER BY seq DESC LIMIT 1").get()!;
    assert.ok(JSON.parse(String(rejected.rejected)).some((r:{reason:string})=>r.reason==='duplicate_curiosity'));
  }finally{await f.close();}
});

test('phase four drops weakest then oldest, protects its choice and active exploration, and night rollback restores all rows',async()=>{
  const f=await fixture();
  try {
    const at=f.now;
    await f.ctx.use('pulse').commit({origin:'owner',summary:'Synthetic overfull imported queue',ops:[
      ...Array.from({length:38},(_,i)=>row(`q-${String(i).padStart(2,'0')}`,at+i,{intensity:i===37?0.3:0.5})),
      row('selected',at-40*86400000,{intensity:0.5}),row('exploring',at-40*86400000,{intensity:0.1,status:'exploring',exploration:'synthetic-run'}),
    ]});
    f.select('selected');f.setNow(at+86400000);await f.ctx.use('pulse').drainDue();
    assert.equal(f.count(),32);
    assert.equal(f.db.prepare("SELECT status FROM curiosities WHERE id='selected'").get()!.status,'open');
    assert.equal(f.db.prepare("SELECT status FROM curiosities WHERE id='exploring'").get()!.status,'exploring');
    assert.equal(f.db.prepare("SELECT status FROM curiosities WHERE id='q-37'").get()!.status,'dropped');
    for(let i=0;i<7;i++)assert.equal(f.db.prepare('SELECT status FROM curiosities WHERE id=?').get(`q-${String(i).padStart(2,'0')}`)!.status,'dropped');
    const night=f.ctx.use('pulse').sleeps().at(-1)!;
    await f.ctx.use('pulse').revertSleep(String(night.id));
    assert.equal(f.count(),40);
    assert.equal(f.db.prepare("SELECT count(*) AS n FROM curiosities WHERE status='dropped'").get()!.n,0);
  }finally{await f.close();}
});

test('expiry uses more than thirty local dates and excludes previously explored open questions',async()=>{
  const f=await fixture();
  try {
    const today=new Date(2026,10,15,12),old=new Date(today);old.setDate(old.getDate()-31);const boundary=new Date(today);boundary.setDate(boundary.getDate()-30);
    await f.ctx.use('pulse').commit({origin:'owner',summary:'Synthetic expiry boundaries',ops:[row('old',old.getTime()),row('boundary',boundary.getTime()),row('experienced',old.getTime(),{exploration:'prior-exploration'})]});
    f.setNow(today.getTime());await f.ctx.use('pulse').drainDue();
    assert.equal(f.db.prepare("SELECT status FROM curiosities WHERE id='old'").get()!.status,'dropped');
    for(const id of ['boundary','experienced'])assert.equal(f.db.prepare('SELECT status FROM curiosities WHERE id=?').get(id)!.status,'open');
  }finally{await f.close();}
});
