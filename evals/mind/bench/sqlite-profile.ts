import { DatabaseSync } from 'node:sqlite';
import { basename } from 'node:path';
import { performance } from 'node:perf_hooks';

type Checkpoint={busy:number;log:number;checkpointed:number};
type TransactionTiming={database:string;phase:string;wallMs:number;cpuMs:number;beginMs:number;commitMs:number;commitCpuMs:number;nativeStatementsMs:number;before:Checkpoint;after:Checkpoint;automaticCheckpoint:boolean;automaticCheckpointCommitUpperBoundMs:number|null};
type CommitTiming={wallMs:number;cpuMs:number;transactions:TransactionTiming[];outsideNativeMs:number;probeMs:number;explicitCheckpointMs:number;automaticCheckpointMs:null};
export function sqliteProfile(){
 const originalExec=DatabaseSync.prototype.exec,originalPrepare=DatabaseSync.prototype.prepare;
 const info=new WeakMap<DatabaseSync,{name:string;synchronous:number;autocheckpoint:number;sqlite:string}>();
 let current:CommitTiming|undefined,active:({database:string;phase:string;start:number;cpu:NodeJS.CpuUsage;beginMs:number;nativeStatementsMs:number;before:Checkpoint})|undefined;
 const cpuMs=(before:NodeJS.CpuUsage)=>{const value=process.cpuUsage(before);return (value.user+value.system)/1000;};
 function metadata(db:DatabaseSync){
  let value=info.get(db);if(!value){
   value={name:basename(String(originalPrepare.call(db,'PRAGMA database_list').get()!.file)).replace('.sqlite',''),synchronous:Number(originalPrepare.call(db,'PRAGMA synchronous').get()!.synchronous),autocheckpoint:Number(originalPrepare.call(db,'PRAGMA wal_autocheckpoint').get()!.wal_autocheckpoint),sqlite:String(originalPrepare.call(db,'SELECT sqlite_version() AS version').get()!.version)};info.set(db,value);
  }return value;
 }
 function probe(db:DatabaseSync):Checkpoint{
  const start=performance.now();
  const value=originalPrepare.call(db,'PRAGMA wal_checkpoint(NOOP)').get() as unknown as Checkpoint;
  if(current)current.probeMs+=performance.now()-start;
  return {busy:Number(value.busy),log:Number(value.log),checkpointed:Number(value.checkpointed)};
 }
 function native(elapsed:number){if(!current)return;if(active)active.nativeStatementsMs+=elapsed;else current.outsideNativeMs+=elapsed;}
 DatabaseSync.prototype.prepare=function(sql:string){
  const start=performance.now(),statement=originalPrepare.call(this,sql);native(performance.now()-start);
  return new Proxy(statement,{get(target,key){const value=Reflect.get(target,key,target) as unknown;if(typeof value!=='function')return value;if(['run','get','all'].includes(String(key)))return (...args:unknown[])=>{const at=performance.now();try{return Reflect.apply(value,target,args);}finally{native(performance.now()-at);}};return value.bind(target);}});
 };
 DatabaseSync.prototype.exec=function(sql:string){
  if(!current)return originalExec.call(this,sql);
  const command=sql.trim().toUpperCase();
  if(command==='BEGIN IMMEDIATE'||command==='BEGIN'){
   const meta=metadata(this),before=probe(this),start=performance.now(),cpu=process.cpuUsage();
   active={database:meta.name,phase:current.transactions.length===0?'journal':meta.name==='pulse'?'pulse participant':`${meta.name} participant`,start,cpu,beginMs:0,nativeStatementsMs:0,before};
   const at=performance.now();originalExec.call(this,sql);active.beginMs=performance.now()-at;return;
  }
  if(command==='COMMIT'&&active){
   const transaction=active,at=performance.now(),cpu=process.cpuUsage();originalExec.call(this,sql);
   const commitMs=performance.now()-at,commitCpuMs=cpuMs(cpu),wallMs=performance.now()-transaction.start,totalCpu=cpuMs(transaction.cpu);active=undefined;
   const after=probe(this),automaticCheckpoint=after.checkpointed>transaction.before.checkpointed&&after.checkpointed===after.log&&after.log>0;
   current.transactions.push({database:transaction.database,phase:transaction.phase,wallMs,cpuMs:totalCpu,beginMs:transaction.beginMs,commitMs,commitCpuMs,nativeStatementsMs:transaction.nativeStatementsMs,before:transaction.before,after,automaticCheckpoint,automaticCheckpointCommitUpperBoundMs:automaticCheckpoint?commitMs:null});return;
  }
  const at=performance.now();try{return originalExec.call(this,sql);}finally{const elapsed=performance.now()-at;if(command.includes('WAL_CHECKPOINT('))current.explicitCheckpointMs+=elapsed;native(elapsed);}
 };
 return {
  metadata:(db:DatabaseSync)=>metadata(db),
  measure<T>(fn:()=>T){
   if(current)throw new Error('nested_profile');
   current={wallMs:0,cpuMs:0,transactions:[],outsideNativeMs:0,probeMs:0,explicitCheckpointMs:0,automaticCheckpointMs:null};const value=current,start=performance.now(),cpu=process.cpuUsage();
   try{const result=fn();value.wallMs=performance.now()-start;value.cpuMs=cpuMs(cpu);if(value.transactions.length!==5)throw new Error(`expected_five_transactions:${value.transactions.length}`);return {result,timing:value};}finally{current=undefined;active=undefined;}
  },
  restore(){DatabaseSync.prototype.exec=originalExec;DatabaseSync.prototype.prepare=originalPrepare;},
 };
}
