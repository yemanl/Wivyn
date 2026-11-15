import assert from 'node:assert/strict';
import { test } from 'node:test';
import { localDay } from './local-day.js';
import { openSelfStore } from '../modules/self/store.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
for(const [zone,instant,date,hours] of [
 ['Asia/Shanghai','2026-11-14T20:00:00Z','2026-11-15',24],
 ['America/New_York','2026-11-15T02:00:00Z','2026-11-14',24],
 ['America/New_York','2026-03-08T16:00:00Z','2026-03-08',23],
 ['America/New_York','2026-11-01T17:00:00Z','2026-11-01',25],
 ['America/Santiago','2026-09-06T16:00:00Z','2026-09-06',23],
] as const)test(`${zone} ${date}: calendar boundary has ${hours} hours and validates next-day ground`,async t=>{
 const previous=process.env.TZ;process.env.TZ=zone;
 t.after(()=>{if(previous===undefined)delete process.env.TZ;else process.env.TZ=previous;});
 const now=Date.parse(instant),day=localDay(now);
 assert.equal(day.date,date);assert.equal(day.nextStart-day.start,hours*3600000);
 assert.deepEqual(localDay(date),day);assert.equal(localDay(day.nextStart-1).date,date);assert.notEqual(localDay(day.nextStart).date,date);
 const root=await mkdtemp(join(tmpdir(),'wivyn-calendar-'));const store=await openSelfStore(root,()=>now);
 try{
  const op={module:'self' as const,op:'narrative',id:'[1]',before:null,after:{id:1,text:'Synthetic narrative',generation:1,live_from:day.nextStart,updated_at:now}};
  assert.deepEqual(store.participant.validate([op],{origin:'sleep',now,injected:new Set()}),[]);
  if(hours!==24)assert.equal(store.participant.validate([{...op,after:{...op.after,live_from:day.start+86400000}}],{origin:'sleep',now,injected:new Set()})[0]?.reason,'ground_requires_new_next_day_version');
 }finally{store.close();await rm(root,{recursive:true,force:true});}
});
