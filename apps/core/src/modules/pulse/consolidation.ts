import { modelInput } from './model-input.js';
import { estimateTokens } from '../../runtime/mind-tokens.js';
import type { ModuleContext } from '../../runtime/module.js';
import type { Op, Rejection } from '../../runtime/mind.js';
import type { SleepPhase } from './sleep.js';
import { promptConstants } from './prompts.js';
import { completeMind, MIND_TIMEOUT_MS } from './completion.js';
export const CONSOLIDATION_SCHEMA='ALTER TABLE changesets ADD COLUMN sleep_data TEXT;';
export const SLEEP_INPUT_TOKEN_LIMIT=16000;
export function sleepConsolidation(ctx:ModuleContext):SleepPhase{
 return {phase:1,async plan({since,now,signal,modelNeeded}){
  if(!ctx.has('memory'))return {ops:[],data:{replayed:[]}};
  const memory=ctx.use('memory');
  if(modelNeeded===false)return {ops:await memory.archive(now,signal),data:{replayed:[]}};
  const input=memory.replay(since,now);
  const episodes=[...input.episodes],neighbors=[...input.neighbors];
  const serialize=()=>modelInput({episodes,neighbors},now);
  while(estimateTokens(promptConstants.consolidation!+serialize())>SLEEP_INPUT_TOKEN_LIMIT-1000){
   if(neighbors.length)neighbors.pop();else if(episodes.length)episodes.pop();else throw new Error('sleep_prompt_exceeds_budget');
  }
  const ids=episodes.map(node=>node.id);
  if(!episodes.length&&modelNeeded!==true)return {ops:await memory.archive(now,signal),data:{replayed:[]}};
  const result=await completeMind(ctx,{slot:'mind',system:promptConstants.consolidation!,input:serialize(),maxTokens:6000,timeoutMs:MIND_TIMEOUT_MS,signal});
  if(typeof result!=='string')return {ops:await memory.archive(ctx.now(),signal),rejected:[result],data:{replayed:ids}};
  signal.throwIfAborted();
  let output:unknown;
  try{output=JSON.parse(result);}catch{output=null;}
  const items=(output as {reflections?:unknown})?.reflections;
  const ops:Op[]=[],rejected:Rejection[]=[];
  if(!Array.isArray(items))rejected.push({op:{module:'memory',op:'reflection',id:'output',before:null,after:JSON.stringify(output)},reason:'expected_reflections_array'});
  const targets=new Set<string>();
  for(const [index,item]of (Array.isArray(items)?items:[]).entries()){
   const target=(item as {target?:string})?.target;
   if(index>=8||target&&targets.has(target)){rejected.push({op:{module:'memory',op:'reflection',id:String(index),before:null,after:JSON.stringify(item)},reason:'reflection_limit_or_duplicate_target'});continue;}
   const prepared=memory.reflect(item,ids,ctx.now());rejected.push(...prepared.rejected);
   if(!prepared.rejected.length){ops.push(...prepared.ops);if(target)targets.add(target);}
  }
  for(const op of await memory.archive(ctx.now(),signal))if(!ops.some(prior=>prior.module===op.module&&prior.op===op.op&&prior.id===op.id))ops.push(op);
  return {ops,rejected,data:{replayed:ids}};
 }};
}
