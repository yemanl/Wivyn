import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APPLIED_SCHEMA, openMindStore } from './mind-store.js';
import { rowParticipant } from './mind-rows.js';
import { KIND_SCHEMA, LOG_SCHEMA, mindLog } from '../modules/pulse/log.js';

test('historical rows survive column removal, cold replay and compensation while new writes reject removed columns', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-removed-column-'));
  const journal = await openMindStore(join(root, 'pulse.sqlite'), [LOG_SCHEMA, KIND_SCHEMA]);
  const path = join(root, 'memory/memory.sqlite');
  try {
    const oldSchema = `CREATE TABLE tombstones (id TEXT PRIMARY KEY, scope TEXT NOT NULL, spans TEXT NOT NULL, simhash TEXT, created_at INTEGER NOT NULL); ${APPLIED_SCHEMA}`;
    const old = await openMindStore(path, [oldSchema]);
    const participant = (
      await rowParticipant(
        old,
        'memory',
        { tombstones: { keys: ['id'], columns: ['id', 'scope', 'spans', 'simhash', 'created_at'] } },
        () => 1000,
      )
    ).participant;
    const row = { id: 'historical', scope: 'turns', spans: '[["synthetic","old"]]', simhash: null, created_at: 1000 };
    const record = mindLog(journal, () => [participant], () => 1000).commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Synthetic historical barrier',
      ops: [{ module: 'memory', op: 'tombstones', id: '["historical"]', before: null, after: row }],
    });
    old.close();
    for (const suffix of ['', '-wal', '-shm']) await rm(path + suffix, { force: true });
    const newSchema = `CREATE TABLE tombstones (id TEXT PRIMARY KEY, scope TEXT NOT NULL, spans TEXT NOT NULL, created_at INTEGER NOT NULL); ${APPLIED_SCHEMA}`;
    const currentDb = await openMindStore(path, [newSchema]);
    const currentParticipant = (
      await rowParticipant(
        currentDb,
        'memory',
        { tombstones: { keys: ['id'], columns: ['id', 'scope', 'spans', 'created_at'] } },
        () => 1000,
      )
    ).participant;
    try {
      const log = mindLog(journal, () => [currentParticipant], () => 1000);
      log.replay();
      assert.equal(currentDb.prepare('SELECT count(*) AS n FROM tombstones').get()!.n, 1);
      assert.equal(Object.hasOwn(currentDb.prepare('SELECT * FROM tombstones').get()!, 'simhash'), false);
      assert.deepEqual(log.revert(record.changesetId).skipped, []);
      assert.equal(currentDb.prepare('SELECT count(*) AS n FROM tombstones').get()!.n, 0);
      const rejected = log.commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Reject removed schema field',
        ops: [{ module: 'memory', op: 'tombstones', id: '["new"]', before: null, after: { ...row, id: 'new' } }],
      });
      assert.equal(rejected.rejected[0]!.reason, 'invalid_row_columns');
    } finally {
      currentDb.close();
    }
  } finally {
    journal.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('historical images give appended nullable columns SQL NULL, compensate correctly, and never relax new proposals or infer required defaults',async()=>{
 const root=await mkdtemp(join(tmpdir(),'wivyn-nullable-column-'));
 const schema=`CREATE TABLE records(id TEXT PRIMARY KEY,body TEXT NOT NULL); ${APPLIED_SCHEMA}`;
 const path=join(root,'self.sqlite'),journal=await openMindStore(join(root,'pulse.sqlite'),[LOG_SCHEMA,KIND_SCHEMA]);
 let db=await openMindStore(path,[schema]);
 let participant=(await rowParticipant(db,'self',{records:{keys:['id'],columns:['id','body']}},()=>1000)).participant;
 const log=mindLog(journal,()=>[participant],()=>1000);
 try{
  const row={id:'historical',body:'Synthetic historical value'};
  const created=log.commit({origin:'owner',kind:'owner_revise',summary:'Historical two-column row',ops:[{module:'self',op:'records',id:'["historical"]',before:null,after:row}]});
  const historical=log.records()[0]!;
  db.close();for(const suffix of ['','-wal','-shm'])await rm(path+suffix,{force:true});
  db=await openMindStore(path,[schema,'ALTER TABLE records ADD COLUMN added_at INTEGER;']);
  participant=(await rowParticipant(db,'self',{records:{keys:['id'],columns:['id','body','added_at']}},()=>1000)).participant;
  log.replay();assert.deepEqual({...db.prepare('SELECT * FROM records').get()!},{...row,added_at:null});
  assert.deepEqual(log.revert(created.changesetId).skipped,[]);assert.equal(db.prepare('SELECT count(*) AS n FROM records').get()!.n,0);
  const rejected=log.commit({origin:'owner',kind:'owner_revise',summary:'New rows require the current complete image',ops:[{module:'self',op:'records',id:'["new"]',before:null,after:{...row,id:'new'}}]});
  assert.equal(rejected.rejected[0]!.reason,'invalid_row_columns');
  const required=await openMindStore(join(root,'required.sqlite'),[schema,"ALTER TABLE records ADD COLUMN required_value TEXT NOT NULL DEFAULT 'fixed';"]);
  try{
   const unsupported=(await rowParticipant(required,'self',{records:{keys:['id'],columns:['id','body','required_value']}},()=>1000)).participant;
   assert.throws(()=>unsupported.apply(historical),/invalid_column_value/);
   assert.equal(required.prepare('SELECT count(*) AS n FROM records').get()!.n,0);
  }finally{required.close();}
 }finally{db.close();journal.close();await rm(root,{recursive:true,force:true});}
});
