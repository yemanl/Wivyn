import type { MindValue, Op, ChangesetRecord } from '../../runtime/mind.js';
import { reflectionPositions } from '../../runtime/mind-episodes.js';
import { memoryOp, type MemoryStore } from './store.js';
export function consolidation(store:MemoryStore){
 function replay(since:number,now:number){
  const ids=store.db.prepare("SELECT n.id FROM nodes n WHERE n.kind='episode' AND n.status='active' AND n.created_at>? AND n.created_at<=? AND EXISTS(SELECT 1 FROM evidence e WHERE e.node_id=n.id) ORDER BY n.salience DESC,n.created_at DESC,n.id LIMIT 40").all(since,now).map(row=>String(row.id));
  const neighbors=new Set<string>();
  for(const id of ids)for(const row of store.db.prepare('SELECT CASE WHEN src=? THEN dst ELSE src END AS id FROM edges WHERE src=? OR dst=? ORDER BY weight DESC,src,dst LIMIT 8').all(id,id,id))neighbors.add(String(row.id));
  return {episodes:store.nodes(ids),neighbors:store.nodes([...neighbors].filter(id=>!ids.includes(id))).map(node=>node.source==='reflected'?{id:node.id,kind:node.kind,source:node.source,generation:node.generation}:node)};
 }
 function archive(now:number):readonly Op[]{
  return store.db.prepare("SELECT * FROM nodes WHERE status='active' AND created_at<? ORDER BY created_at,id LIMIT 128").all(now-90*86400000).filter(row=>{
   const accesses=JSON.parse(String(row.recent_access)) as number[];
   const activation=Math.log(0.5+accesses.reduce((sum,at)=>sum+(1+Math.max(0,now-at)/86400000)**-0.4,0));
   return activation<Math.log(0.6);
  }).map(row=>memoryOp('nodes',{...row,status:'archived'} as MindValue,row as MindValue));
 }
 function revertEffects(record:ChangesetRecord,now:number):readonly Op[]{
  if(record.origin!=='sleep')return [];
  return record.ops.filter(op=>op.module==='memory'&&op.op==='nodes'&&op.before===null&&op.after!==null&&(op.after as Record<string,MindValue>).source==='reflected').map(op=>{
   const turns=record.ops.filter(candidate=>candidate.module==='memory'&&candidate.op==='evidence'&&candidate.after!==null&&(candidate.after as Record<string,MindValue>).node_id===(op.after as Record<string,MindValue>).id).map(candidate=>{const row=candidate.after as Record<string,MindValue>;return {conversationId:String(row.conversation_id),requestId:String(row.request_id)};});
   return memoryOp('tombstones',{id:`reflection-${record.id}-${JSON.parse(op.id)[0]}`,scope:'reflection',spans:reflectionPositions(turns),created_at:now});
  });
 }
 return {replay,archive,revertEffects,reappraise(ids:readonly string[],now:number){return ids.flatMap(id=>{const row=store.db.prepare("SELECT * FROM nodes WHERE id=? AND kind='episode'").get(id);return row?[memoryOp('nodes',{...row,arousal:Number(row.arousal)*0.9} as MindValue,row as MindValue)]:[];});}};
}
