import { createHash } from 'node:crypto';
import type { Op } from '../../runtime/mind.js';
import { canonical } from '../../runtime/mind-store.js';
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
export function memoryEmbeddings(store: MemoryStore) {
  const db=store.db;
  const cache = new Map<string, Cue>();
  function refresh(id:string) {
    const row=db.prepare("SELECT n.id,n.title,n.when_to_recall,e.model,e.text_hash FROM nodes n LEFT JOIN cue_embeddings e ON e.node_id=n.id WHERE n.id=? AND n.status='active'").get(id);
    if(!row){cache.delete(id);return;}
    const text=cueText(String(row.title),String(row.when_to_recall));
    const prior=cache.get(id);
    cache.set(id,{nodeId:id,text,textHash:prior?.text===text?prior.textHash:textHash(text),embedded:row.model===null?null:{model:String(row.model),textHash:Buffer.from(row.text_hash as Uint8Array).toString('hex')}});
  }
  for(const row of db.prepare("SELECT id FROM nodes WHERE status='active'").all())refresh(String(row.id));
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
    const all=db.prepare('SELECT * FROM cue_embeddings').all();
    const existingEdges=db.prepare("SELECT * FROM edges WHERE kind='similar_cue'").all();
    const values=new Map(input.values.map(value=>[value.nodeId,value]));
    const current=new Map(cues().map(cue=>[cue.nodeId,cue]));
    const ops:Op[]=[];
    const changedModel=all.some(row=>row.model!==input.model);
    if(input.model===null||changedModel)for(const row of existingEdges)ops.push(memoryOp('edges',null,row as never));
    for(const row of all)if((input.model===null||row.model!==input.model||!current.has(String(row.node_id)))&&!values.has(String(row.node_id)))ops.push(memoryOp('cue_embeddings',null,row as never));
    if(input.model===null)return ops;
    for(const value of input.values){
      if(current.get(value.nodeId)?.textHash!==value.textHash)continue;
      if(!value.vector.length||value.vector.some(n=>!Number.isFinite(n))||!value.vector.some(n=>n!==0))throw new Error('invalid_cue_vector');
      const vector=Buffer.alloc(value.vector.length*4);value.vector.forEach((n,i)=>vector.writeFloatLE(n,i*4));
      if(Array.from({length:value.vector.length},(_,i)=>vector.readFloatLE(i*4)).some(n=>!Number.isFinite(n)))throw new Error('invalid_cue_vector');
      const before=db.prepare('SELECT * FROM cue_embeddings WHERE node_id=?').get(value.nodeId)??null;
      ops.push(memoryOp('cue_embeddings',{node_id:value.nodeId,model:input.model,dims:value.vector.length,vector:[...vector],text_hash:[...Buffer.from(value.textHash,'hex')]},before as never));
    }
    if(input.weave){
      const vectors=cueVectors(input.model);
      const desired=new Map<string,Record<string,string|number>>();
      for(const src of vectors){
        const neighbors=vectors.filter(dst=>dst.nodeId!==src.nodeId).map(dst=>({id:dst.nodeId,score:Math.max(-1,Math.min(1,cosine(src.vector,dst.vector)))})).filter(dst=>dst.score>=0.75).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id)).slice(0,8);
        for(const dst of neighbors)desired.set(JSON.stringify([src.nodeId,dst.id,'similar_cue']),{src:src.nodeId,dst:dst.id,kind:'similar_cue',weight:dst.score,updated_at:input.now});
      }
      for(const row of existingEdges)if(!desired.has(JSON.stringify([row.src,row.dst,row.kind]))&&!ops.some(op=>op.op==='edges'&&op.id===JSON.stringify([row.src,row.dst,row.kind])))ops.push(memoryOp('edges',null,row as never));
      for(const [id,row]of desired){
        const before=existingEdges.find(edge=>canonical([edge.src,edge.dst,edge.kind])===id)??null;
        if(before&&Number(before.weight)===row.weight)continue;
        ops.push(memoryOp('edges',row,before as never));
      }
    }
    return ops;
  }
  return {cues,cueVectors,embedPlan,hasCueData:()=>Boolean(db.prepare("SELECT 1 FROM cue_embeddings UNION ALL SELECT 1 FROM edges WHERE kind='similar_cue' LIMIT 1").get())};
}
