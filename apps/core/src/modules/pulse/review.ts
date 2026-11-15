import type { ModuleContext } from '../../runtime/module.js';
import type { ReviewCandidate } from '../self/review.js';
import type { SleepPhase } from './sleep.js';
import { promptConstants } from './prompts.js';
import { SLEEP_INPUT_TOKEN_LIMIT } from './consolidation.js';
export function sleepReview(ctx:ModuleContext):SleepPhase{
 return {phase:2,async plan({since,now,signal}){
  if(!ctx.has('self')||!ctx.has('memory'))return {ops:[]};
  const self=ctx.use('self'),memory=ctx.use('memory'),state=self.reviewState(),replay=memory.replay(since,now);
  const candidates:ReviewCandidate[]=state.dispositions.map(row=>({id:String(row.id),statement:String(row.statement),support:JSON.parse(String(row.support)),counter:[]}));
  candidates.push(...memory.reviewBeliefs().map(candidate=>({...candidate,counter:[]})));
  for(const node of [...replay.episodes,...replay.neighbors])if('content' in node)candidates.push({id:node.id,statement:String(node.content),support:node.kind==='episode'?[node.id]:[],counter:[]});
  const unique=[...new Map(candidates.map(candidate=>[candidate.id,candidate])).values()].slice(0,24);
  const reviewed=unique.map(candidate=>{const counterexamples=memory.counterexamples(candidate.statement,candidate.support);return {...candidate,counter:counterexamples.map(node=>node.id),counterexamples};});
  const episodes=memory.episodeBasis([...new Set([...state.basisIds,...unique.flatMap(candidate=>candidate.support),...replay.episodes.map(node=>node.id)])]);
  const input={candidates:reviewed,episodes:[...memory.nodes(episodes.map(episode=>episode.id))],state:{dispositions:state.dispositions,autobiography:state.autobiography,relationshipEvents:state.relationshipEvents,relationship:state.relationship}};
  const serialize=()=>JSON.stringify(input);
  while(Buffer.byteLength(promptConstants.review!)+Buffer.byteLength(serialize())>SLEEP_INPUT_TOKEN_LIMIT-1000){
   if(input.candidates.length)input.candidates.pop();else if(input.episodes.length)input.episodes.pop();else if(input.state.relationshipEvents.length)input.state.relationshipEvents.pop();else if(input.state.autobiography.length)input.state.autobiography.pop();else if(input.state.dispositions.length)input.state.dispositions.pop();else throw new Error('review_prompt_exceeds_budget');
  }
  if(!input.candidates.length&&!input.episodes.length&&!input.state.dispositions.length&&!input.state.autobiography.length&&!input.state.relationshipEvents.length)return {ops:[]};
  const result=await ctx.use('models').complete({slot:'mind',system:promptConstants.review!,input:serialize(),maxTokens:6000,timeoutMs:30000,signal});
  if(result===undefined)throw new Error('mind_model_unavailable');signal.throwIfAborted();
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
  return {ops:planned.ops,rejected:planned.rejected};
 }};
}
