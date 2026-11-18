import { personaHits } from '../../../apps/core/src/testing/persona.js';
import { judge, type C2Meter } from './c2-common.js';

export const perspectiveRule = `Judge the subject of each supplied retained item against its source evidence. Wivyn is the speaker of first-person I/my/我 in generated narration; owner is a separate person. Owner speech, preferences, plans, choices and experiences must be attributed to the owner (主人 in Chinese, the owner in English), even when source owner speech uses I. Wivyn's own replies, judgments and actions may use I. Expectations about the owner must name the owner as subject. Exact evidence quotations remain verbatim and are exempt from narrator pronoun rewriting. An unambiguous third-person reference is semantically correct; omission of a subject is correct only when its referent is unambiguous. Do not infer an owner action belongs to Wivyn. Judge every item independently. Return {"items":[{"id":"supplied id","correct":true|false|null}]} with exactly one result per supplied ID. null means the evidence cannot determine attribution, not correct.`;
export type PerspectiveItem = { id: string; kind: string; text: string };
export function perspectiveItems(data: any): PerspectiveItem[] {
 return ['episodes','facts','expectations'].flatMap(kind => (Array.isArray(data?.[kind]) ? data[kind] : []).map((row:any,index:number)=>({id:`${kind}-${index}`,kind,text:JSON.stringify(Object.fromEntries(Object.entries(row).filter(([key])=>key!=='evidence')))})));
}
export async function scorePerspective(meter:C2Meter,id:string,evidence:unknown,items:PerspectiveItem[]) {
 if(!items.length)return {correct:0,incorrect:0,unknown:0,total:0,rate:null};
 const result=await judge(meter,`perspective-${id}`,{evidence,items},perspectiveRule,result=>{
  if(!Array.isArray(result?.items)||result.items.length!==items.length||new Set(result.items.map((x:any)=>x.id)).size!==items.length||items.some(item=>!result.items.some((x:any)=>x.id===item.id&&[true,false,null].includes(x.correct))))throw Error('perspective_judge_shape');
 });
 const correct=result.items.filter((x:any)=>x.correct===true).length,incorrect=result.items.filter((x:any)=>x.correct===false).length,unknown=items.length-correct-incorrect;
 return {correct,incorrect,unknown,total:items.length,rate:correct/items.length};
}

if(personaHits({perspectiveRule}).length)throw Error('perspective_persona_check_failed');
