import type { DatabaseSync } from 'node:sqlite';
import type { MindValue } from '../../runtime/mind.js';
import type { ModuleContext } from '../../runtime/module.js';
import type { ReviewCandidate } from '../self/review.js';
import type { SleepPhase } from './sleep.js';
import { promptConstants } from './prompts.js';
import { completeMind, MIND_TIMEOUT_MS } from './completion.js';
import { SLEEP_INPUT_TOKEN_LIMIT } from './consolidation.js';
export const REVIEW_QUEUE_SCHEMA='CREATE TABLE candidate_reviews(id TEXT PRIMARY KEY, at INTEGER NOT NULL);';
export const reviewTables={candidate_reviews:{keys:['id'],columns:['id','at']}};
export function sleepReview(ctx:ModuleContext,db:()=>DatabaseSync):SleepPhase{
 return {phase:2,async plan({since,now,signal,modelNeeded}){
  if(modelNeeded===false||!ctx.has('self')||!ctx.has('memory'))return {ops:[]};
  const times=Object.fromEntries(db().prepare('SELECT id,at FROM candidate_reviews').all().map(row=>[String(row.id),Number(row.at)]));
  const self=ctx.use('self'),memory=ctx.use('memory'),state=self.reviewState(times),replay=memory.replay(since,now);
  const fresh:ReviewCandidate[]=replay.episodes.map(node=>({id:node.id,statement:node.content,support:[node.id],counter:[]}));
  const existing:ReviewCandidate[]=[...state.dispositions.map(row=>({id:String(row.id),statement:String(row.statement),support:JSON.parse(String(row.support)) as string[],counter:[]})),...memory.reviewBeliefs(times).map(candidate=>({...candidate,counter:[]}))].sort((a,b)=>(times[a.id]??-1)-(times[b.id]??-1)||a.id.localeCompare(b.id));
  const candidates=[...fresh.slice(0,8),...existing.slice(0,16),...fresh.slice(8),...existing.slice(16)];
  const unique=[...new Map(candidates.map(candidate=>[candidate.id,candidate])).values()].slice(0,24);
  const reviewed=unique.map(candidate=>{const counterexamples=memory.counterexamples(candidate.statement,candidate.support);return {...candidate,counter:counterexamples.map(node=>node.id),counterexamples};});
  const episodes=memory.episodeBasis([...new Set([...replay.episodes.map(node=>node.id),...unique.flatMap(candidate=>candidate.support),...state.basisIds])]);
  const input={candidates:reviewed,episodes:[...memory.nodes(episodes.map(episode=>episode.id))],state:{dispositions:state.dispositions,autobiography:state.autobiography,relationshipEvents:state.relationshipEvents,relationship:state.relationship}};
  const serialize=()=>JSON.stringify(input);
  while(Buffer.byteLength(promptConstants.review!)+Buffer.byteLength(serialize())>SLEEP_INPUT_TOKEN_LIMIT-1000){
   if(input.state.relationshipEvents.length)input.state.relationshipEvents.pop();else if(input.state.autobiography.length)input.state.autobiography.pop();else if(input.state.dispositions.length)input.state.dispositions.pop();else if(input.candidates.length>1)input.candidates.pop();else if(input.episodes.length)input.episodes.pop();else if(input.candidates.length)input.candidates.pop();else throw new Error('review_prompt_exceeds_budget');
  }
  if(!state.needsRebuild&&!input.candidates.length&&!input.episodes.length&&!input.state.dispositions.length&&!input.state.autobiography.length&&!input.state.relationshipEvents.length)return {ops:[]};
  const result=await completeMind(ctx,{slot:'mind',system:promptConstants.review!,input:serialize(),maxTokens:6000,timeoutMs:MIND_TIMEOUT_MS,signal});
  if(typeof result!=='string')return {ops:[],rejected:[result]};signal.throwIfAborted();
  let raw:unknown;
  try{raw=JSON.parse(result);}catch{raw=null;}
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||!Array.isArray((raw as {verdicts?:unknown}).verdicts))return {ops:[],rejected:[{op:{module:'self',op:'review',id:'output',before:null,after:JSON.stringify(raw)},reason:'invalid_review_object'}]};
  const context={now:ctx.now(),candidates:input.candidates,episodes:memory.episodeBasis(episodes.map(episode=>episode.id)).filter(episode=>input.episodes.some(node=>node.id===episode.id)||state.basisIds.includes(episode.id))};
  const planned=self.reviewPlan(raw,context);
  const beliefs=(raw as {beliefs?:unknown})?.beliefs;
  if(Array.isArray(beliefs))for(const [index,item]of beliefs.entries()){
   const candidate=(item as {target?:string})?.target;
   if(index>=8||!candidate||!planned.verdicts.has(candidate)||planned.verdicts.get(candidate)==='drop'){
    planned.rejected.push({op:{module:'memory',op:'reflection',id:String(index),before:null,after:JSON.stringify(item)},reason:'counterexample_verdict_required'});continue;
   }
   const reflected=memory.reflect(item,input.episodes.map(node=>node.id),ctx.now());planned.ops.push(...reflected.ops);planned.rejected.push(...reflected.rejected);
  }
  for(const id of planned.verdicts.keys())planned.ops.push({module:'pulse',op:'candidate_reviews',id:JSON.stringify([id]),before:(db().prepare('SELECT * FROM candidate_reviews WHERE id=?').get(id)??null) as MindValue,after:{id,at:ctx.now()}});
  return {ops:planned.ops,rejected:planned.rejected};
 }};
}
