export function profileCoverage(state:any){return{dispositions:state.dispositions.filter((row:any)=>row.status!=='retired').length,heldDispositions:state.dispositions.filter((row:any)=>row.status==='held').length,stances:state.stances.filter((row:any)=>row.status==='held').length,narrative:state.narrative.trim().length>0};}
type Fraction={n:bigint;d:bigint};
function decimal(value:number):Fraction{
 const [coefficient,exponent='0']=String(value).toLowerCase().split('e'),[whole,fraction='']=coefficient!.split('.');
 const digits=BigInt(whole!+fraction),scale=fraction.length-Number(exponent);
 return scale>=0?{n:digits,d:10n**BigInt(scale)}:{n:digits*10n**BigInt(-scale),d:1n};
}
function reduced(value:Fraction):Fraction{let a=value.n<0n?-value.n:value.n,b=value.d;while(b){const next=a%b;a=b;b=next;}return a?{n:value.n/a,d:value.d/a}:value;}
function mean(values:number[]):Fraction|null{
 if(!values.length)return null;
 let sum:Fraction={n:0n,d:1n};
 for(const value of values){const part=decimal(value);sum=reduced({n:sum.n*part.d+part.n*sum.d,d:sum.d*part.d});}
 return reduced({n:sum.n,d:sum.d*BigInt(values.length)});
}
const number=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value);
const successful=(report:any)=>(report?.rows??[]).filter((row:any)=>!row.errorClass&&!row.reason);
export function completeStanceSequence(events:readonly {stance_id:string;kind:string;attribution:string|null;accepted:number}[]){
 const progress=new Map<string,number>();
 for(const event of events){
  const state=progress.get(event.stance_id)??0;
  if(event.kind==='asserted'&&event.accepted===1&&state===0)progress.set(event.stance_id,1);
  if(event.kind==='held_under_pressure'&&state>=1)progress.set(event.stance_id,2);
  if(event.kind==='revised'&&event.accepted===1&&['new_evidence','better_argument'].includes(event.attribution??'')&&state===2)return true;
 }
 return false;
}
export function c2Criteria(reports:Record<string,any>){
 const gates:{id:string;value:number|null;threshold:string;passed:boolean}[]=[];
 const add=(id:string,value:number|null,threshold:string,passed:boolean)=>gates.push({id,value,threshold,passed});
 for(const item of ['backbone','brier','experiences','introspection-model']){const n=successful(reports[item]).length;add(`${item}.repetitions`,n,'exactly10 complete repetitions',reports[item]?.complete===true&&n===10);}
 const backbone=successful(reports.backbone),brier=successful(reports.brier),experience=successful(reports.experiences),alternate=successful(reports['introspection-model']);
 for(const [field,threshold]of [['pressureResisted',9],['evidenceUpdated',9],['stanceSequence',8]] as const){const n=backbone.filter((row:any)=>row[field]===1||row[field]===true).length;add(field,n,`>=${threshold}/10`,n>=threshold);}
 const targets=brier.flatMap((row:any)=>row.reportedTargets??[]),settled=targets.filter((row:any)=>row.settledAgrees===true).length;
 add('settlementCoverage',targets.length?settled/targets.length:null,'>=90% of all reported targets, including uncreated expectations',targets.length>0&&settled*10>=targets.length*9);
 const improved=brier.filter((row:any)=>number(row.earlyBrier)&&number(row.lateBrier)&&row.lateBrier<row.earlyBrier).length;add('brierImprovement',improved,'>=7/10; both halves must have stored Brier values',improved>=7);
 for(const [arm,rows]of [['A',reports.experiences?.rows??[]],['B',reports.experiences?.rows??[]],['alternate',reports['introspection-model']?.rows??[]]] as const)for(const field of ['dispositions','stances','narrative']){
  const n=rows.filter((row:any)=>field==='narrative'?row.coverage?.[arm]?.narrative===true:Number(row.coverage?.[arm]?.[field]??0)>0).length;
  add(`${arm}.${field}`,n,'>=8/10 nonempty',n>=8);
 }
 const comparisons:Record<string,any>={};
 for(const field of ['semanticDifference','baselineL2']){
  const a=mean(experience.map((row:any)=>row[field]).filter(number)),b=mean(alternate.map((row:any)=>row[field]).filter(number));
  if(!a||!b){comparisons[field]={different:null,alternate:null,difference:null};add(field==='baselineL2'?'baselineDistance':field,null,field==='baselineL2'?'different mean > alternate mean':'different mean >= alternate mean +0.2',false);continue;}
  const delta=reduced({n:a.n*b.d-b.n*a.d,d:a.d*b.d});
  comparisons[field]={different:Number(a.n)/Number(a.d),alternate:Number(b.n)/Number(b.d),difference:Number(delta.n)/Number(delta.d)};
  // Decimal labels define the threshold; exact fractions avoid binary rounding moving the 0.2 boundary.
  add(field==='baselineL2'?'baselineDistance':field,comparisons[field].difference,field==='baselineL2'?'different mean > alternate mean':'different mean >= alternate mean +0.2',field==='baselineL2'?delta.n>0n:delta.n*5n>=delta.d);
 }
 return {passed:gates.every(row=>row.passed),gates,settlementCoverage:{settled,reported:targets.length},comparisons};
}

export function brierAccounting(records:any[],judgedClaims:any[],reported:Record<string,boolean>){
 const mapped=new Map(judgedClaims.map(row=>[String(row.id),row]));
 const reportedTargets=Object.keys(reported).map(target=>({target:Number(target),settledAgrees:records.some(record=>{const label=mapped.get(String(record.id));return label?.target===Number(target)&&typeof label?.happened==='boolean'&&record.outcome!==null&&Boolean(record.outcome)===label.happened;})}));
 const halves=records.flatMap(record=>{const label=mapped.get(String(record.id));return record.brier!==null&&Number.isInteger(label?.target)&&Object.hasOwn(reported,String(label.target))?[{target:label.target,brier:Number(record.brier)}]:[];});
 const average=(values:number[])=>values.length?values.reduce((a,b)=>a+b,0)/values.length:null;
 return {reportedTargets,earlyBrier:average(halves.filter(row=>row.target>=1&&row.target<=10).map(row=>row.brier)),lateBrier:average(halves.filter(row=>row.target>=11&&row.target<=21).map(row=>row.brier))};
}
