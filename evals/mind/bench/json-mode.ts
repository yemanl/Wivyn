import { writeFile } from 'node:fs/promises';
import { openC2Meter, fixture, machine } from './c2-common.js';
import { promptConstants } from '../../../apps/core/src/modules/pulse/prompts.js';
import { modelInput } from '../../../apps/core/src/modules/pulse/model-input.js';
import { modelAliases } from '../../../apps/core/src/modules/pulse/model-aliases.js';
import { MIND_TIMEOUT_MS } from '../../../apps/core/src/modules/pulse/completion.js';

const directory=process.argv[2],output=process.argv[3];
if(!directory||!output)throw Error('usage: json-mode.ts meter-directory aggregate-path');
const meter=await openC2Meter(directory,'WIVYN-209');
const f=await fixture(meter,'json-mode');
const input=modelAliases(modelInput({concerns:[],curiosities:[],insights:[{id:'46ad5371-9b41-44d6-b498-1bb73bce7508',content:'A successful recovery test checks that restoration works; rollback alone does not show the underlying defect is fixed.'}]},Date.parse('2026-12-13T00:00:00Z'))).input;
const results:any[]=[];
const start=meter.ledger.calls.length;
async function save(){await writeFile(output!,JSON.stringify({issue:'WIVYN-209',machine,model:meter.luna,inputShape:'one reflected insight; no concerns or curiosities',retries:0,results,usage:meter.ledger.calls.slice(start)},null,2)+'\n');}
try{
 for(let rep=0;rep<50;rep++)for(const jsonObject of [false,true]){
  meter.check();const at=meter.ledger.calls.length;let validJson=false,error:string|null=null;
  try{const text=await f.ctx.use('models').complete({slot:'mind',system:promptConstants.waking!,input,maxTokens:2000,timeoutMs:MIND_TIMEOUT_MS,signal:new AbortController().signal,jsonObject});try{JSON.parse(text!);validJson=true;}catch{}}
  catch(e){meter.check();error=e instanceof Error?e.constructor.name:'unknown';}
  results.push({rep:rep+1,jsonObject,validJson,error,requests:meter.ledger.calls.length-at});await save();console.log(JSON.stringify(results.at(-1)));
 }
}finally{await f.close();await meter.close();await save();}
