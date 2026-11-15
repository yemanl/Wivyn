import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import type { Op } from '../../runtime/mind.js';
import { setImmediate as yieldLoop } from 'node:timers/promises';
import { memoryOp, type MemoryStore } from './store.js';
import type { MemoryApi, Cue } from './types.js';
export const cueText = (title: string, when: string) => `${title}\n${when}`;
const textHash = (text: string) => createHash('sha256').update(text).digest('hex');
export function cosine(a: readonly number[], b: readonly number[]): number {
  if(a.length!==b.length)return 0;
  let dot=0,aa=0,bb=0;
  for(let i=0;i<a.length;i++){dot+=a[i]!*b[i]!;aa+=a[i]!**2;bb+=b[i]!**2;}
  return aa&&bb?dot/Math.sqrt(aa*bb):0;
}
export async function memoryEmbeddings(store: MemoryStore) {
  const db=store.db;
  const cache = new Map<string, Cue>();
  function refresh(id:string) {
    const row=db.prepare("SELECT n.id,n.title,n.when_to_recall,e.model,e.text_hash FROM nodes n LEFT JOIN cue_embeddings e ON e.node_id=n.id WHERE n.id=? AND n.status='active'").get(id);
    if(!row){cache.delete(id);return;}
    cacheRow(row);
  }
  function cacheRow(row:Record<string,unknown>){
    const id=String(row.id);
    const text=cueText(String(row.title),String(row.when_to_recall));
    const prior=cache.get(id);
    cache.set(id,{nodeId:id,text,textHash:prior?.text===text?prior.textHash:textHash(text),embedded:row.model===null?null:{model:String(row.model),textHash:Buffer.from(row.text_hash as Uint8Array).toString('hex')}});
  }
  let started=performance.now();
  for(const row of db.prepare("SELECT n.id,n.title,n.when_to_recall,e.model,e.text_hash FROM nodes n LEFT JOIN cue_embeddings e ON e.node_id=n.id WHERE n.status='active'").iterate()){
    cacheRow(row);
    if(performance.now()-started>=4){await yieldLoop();started=performance.now();}
  }
  store.onChange(ops=>{
    const ids=new Set<string>();
    for(const op of ops)if(op.op==='nodes'||op.op==='cue_embeddings') {
      const row=(op.after??op.before) as Record<string,unknown>;
      if(op.op==='cue_embeddings'||op.after===null||op.before===null||['title','when_to_recall','status'].some(k=>(op.before as Record<string,unknown>)[k]!==row[k]))ids.add(String(op.op==='nodes'?row.id:row.node_id));
    }
    for(const id of ids)refresh(id);
  });
  function cues():readonly Cue[]{return [...cache.values()];}
  function cueVectors(model:string){
    return db.prepare("SELECT e.*,n.title,n.when_to_recall FROM cue_embeddings e JOIN nodes n ON n.id=e.node_id WHERE e.model=? AND n.status='active' ORDER BY e.node_id").all(model).filter(row=>Buffer.from(row.text_hash as Uint8Array).toString('hex')===textHash(cueText(String(row.title),String(row.when_to_recall)))).map(row=>{
      const bytes=Buffer.from(row.vector as Uint8Array);
      const vector=Array.from({length:Number(row.dims)},(_,i)=>bytes.readFloatLE(i*4));
      return {nodeId:String(row.node_id),vector};
    });
  }
  function embedPlan(input:Parameters<MemoryApi['embedPlan']>[0]):readonly Op[]{
    const ops:Op[]=[];
    for(const value of input.values){
      if(cache.get(value.nodeId)?.textHash!==value.textHash)continue;
      if(!value.vector.length||value.vector.some(n=>!Number.isFinite(n))||!value.vector.some(n=>n!==0))throw new Error('invalid_cue_vector');
      const vector=Buffer.alloc(value.vector.length*4);value.vector.forEach((n,i)=>vector.writeFloatLE(n,i*4));
      if(Array.from({length:value.vector.length},(_,i)=>vector.readFloatLE(i*4)).some(n=>!Number.isFinite(n)))throw new Error('invalid_cue_vector');
      const before=db.prepare('SELECT * FROM cue_embeddings WHERE node_id=?').get(value.nodeId)??null;
      ops.push(memoryOp('cue_embeddings',{node_id:value.nodeId,model:input.model,dims:value.vector.length,vector:[...vector],text_hash:[...Buffer.from(value.textHash,'hex')]},before as never));
    }
    return ops;
  }
  function clearCuePlan(model:string|null,limit:number):readonly Op[]{
    const edges=db.prepare("SELECT * FROM edges WHERE kind='similar_cue' LIMIT ?").all(limit);
    const ops=edges.map(row=>memoryOp('edges',null,row as never));
    if(ops.length<limit)for(const row of db.prepare('SELECT * FROM cue_embeddings WHERE ? IS NULL OR model<>? LIMIT ?').all(model,model,limit-ops.length))ops.push(memoryOp('cue_embeddings',null,row as never));
    return ops;
  }
  async function* weaveBatches(input:Parameters<MemoryApi['weaveBatches']>[0]){
    const vectors:{nodeId:string;vector:Float32Array;key:string}[]=[];
    let offset=0;
    while(true){
      input.signal.throwIfAborted();
      const rows=db.prepare('SELECT * FROM cue_embeddings WHERE model=? ORDER BY node_id LIMIT 64 OFFSET ?').all(input.model,offset);
      if(!rows.length)break;
      offset+=rows.length;
      for(const row of rows){
        const cue=cache.get(String(row.node_id));
        if(!cue||cue.textHash!==Buffer.from(row.text_hash as Uint8Array).toString('hex'))continue;
        const bytes=Buffer.from(row.vector as Uint8Array),vector=new Float32Array(Number(row.dims));
        let norm=0;for(let i=0;i<vector.length;i++){const n=bytes.readFloatLE(i*4);vector[i]=n;norm+=n*n;}
        norm=Math.sqrt(norm);if(!norm)continue;
        for(let i=0;i<vector.length;i++)vector[i]=vector[i]!/norm;
        vectors.push({nodeId:String(row.node_id),vector,key:createHash('sha256').update(bytes).digest('hex')});
      }
      await yieldLoop();
    }
    const wanted=input.nodeIds===null?null:new Set(input.nodeIds);
    const neighborhoods=new Map<string,{id:string;score:number}[]>();
    for(const src of vectors){
      if(input.after!==null&&src.nodeId<=input.after||wanted&&!wanted.has(src.nodeId))continue;
      let best=neighborhoods.get(src.key);
      if(!best){
      best=[];let worst=0,comparisons=0;
      for(const dst of vectors){
        if(++comparisons%64===0){input.signal.throwIfAborted();await yieldLoop();}
        if(dst.vector.length!==src.vector.length)continue;
        let dot=0;for(let i=0;i<src.vector.length;i++)dot+=src.vector[i]!*dst.vector[i]!;
        const score=Math.max(-1,Math.min(1,dot));
        if(score<0.75)continue;
        if(best.length===9){const prior=best[worst]!;if(score<prior.score||score===prior.score&&dst.nodeId.localeCompare(prior.id)>=0)continue;best[worst]={id:dst.nodeId,score};}
        else best.push({id:dst.nodeId,score});
        worst=0;for(let i=1;i<best.length;i++)if(best[i]!.score<best[worst]!.score||best[i]!.score===best[worst]!.score&&best[i]!.id.localeCompare(best[worst]!.id)>0)worst=i;
      }
      neighborhoods.set(src.key,best);
      }
      best=[...best].sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id)).filter(dst=>dst.id!==src.nodeId).slice(0,8);
      const existing=db.prepare("SELECT * FROM edges WHERE src=? AND kind='similar_cue'").all(src.nodeId);
      const desired=new Map(best.map(dst=>[dst.id,dst.score]));
      const ops:Op[]=[];
      for(const row of existing)if(!desired.has(String(row.dst)))ops.push(memoryOp('edges',null,row as never));
      for(const [dst,weight]of desired){const before=existing.find(row=>row.dst===dst);if(before&&Number(before.weight)===weight)continue;ops.push(memoryOp('edges',{src:src.nodeId,dst,kind:'similar_cue',weight,updated_at:input.now},before as never??null));}
      yield {ops,cursor:src.nodeId};
      await yieldLoop();
    }
  }
  return {cues,cueVectors,embedPlan,clearCuePlan,weaveBatches,hasCueData:()=>Boolean(db.prepare("SELECT 1 FROM cue_embeddings UNION ALL SELECT 1 FROM edges WHERE kind='similar_cue' LIMIT 1").get())};
}
