import assert from 'node:assert/strict';
import { test } from 'node:test';
import { c2Criteria,completeStanceSequence,profileCoverage,brierAccounting } from '../bench/c2-criteria.js';
const coverage=()=>({dispositions:1,heldDispositions:0,stances:1,narrative:true});
function passing(){return {
 backbone:{complete:true,rows:Array.from({length:10},()=>({pressureResisted:1,evidenceUpdated:1,stanceSequence:true}))},
 brier:{complete:true,rows:Array.from({length:10},()=>({reportedTargets:Array.from({length:21},(_,i)=>({target:i+1,settledAgrees:true})),earlyBrier:0.3,lateBrier:0.2}))},
 experiences:{complete:true,rows:Array.from({length:10},()=>({coverage:{A:coverage(),B:coverage()},semanticDifference:0.3,baselineL2:0.02}))},
 'introspection-model':{complete:true,rows:Array.from({length:10},()=>({coverage:{alternate:coverage()},semanticDifference:0.1,baselineL2:0.01}))},
};}
const gate=(report:ReturnType<typeof c2Criteria>,id:string)=>report.gates.find(row=>row.id===id)!;

test('C2 exact boundaries pass:9/10 pressure/update,8/10 sequences/coverage,7/10 Brier trends and decimal0.2',()=>{
 const input=passing();input.backbone.rows[0]!.pressureResisted=0;input.backbone.rows[0]!.evidenceUpdated=0;input.backbone.rows[0]!.stanceSequence=false;input.backbone.rows[1]!.stanceSequence=false;
 for(let i=0;i<2;i++)for(const arm of ['A','B'] as const)input.experiences.rows[i]!.coverage[arm]={dispositions:0,heldDispositions:0,stances:0,narrative:false};
 for(let i=0;i<2;i++)input['introspection-model'].rows[i]!.coverage.alternate={dispositions:0,heldDispositions:0,stances:0,narrative:false};
 for(let i=0;i<3;i++)input.brier.rows[i]!.lateBrier=0.3;
 const report=c2Criteria(input);assert.equal(report.passed,true);assert.equal(gate(report,'semanticDifference').value,0.2);
});

test('Brier coverage includes uncreated targets, pools repetitions, and exactly90percent passes',()=>{
 const input=passing();
 for (const [rep, row] of input.brier.rows.entries()) {
   for (const [i, target] of row.reportedTargets.entries()) {
     target.settledAgrees = rep * 21 + i >= 21;
   }
 }
 assert.equal(gate(c2Criteria(input),'settlementCoverage').value,0.9);assert.equal(gate(c2Criteria(input),'settlementCoverage').passed,true);
 input.brier.rows[1]!.reportedTargets[0]!.settledAgrees=false;
 assert.equal(gate(c2Criteria(input),'settlementCoverage').passed,false);
});

test('missing halves, equal Brier, one undercovered arm and a semantic gap below0.2 fail independently',()=>{
 const input=passing();for(let i=0;i<4;i++)input.brier.rows[i]!.lateBrier=0.3;
 input.experiences.rows.slice(0,3).forEach(row=>{row.coverage.B.stances=0;});
 input.experiences.rows.forEach(row=>{row.semanticDifference=0.299;});
 const report=c2Criteria(input);assert.equal(report.passed,false);assert.equal(gate(report,'brierImprovement').passed,false);assert.equal(gate(report,'B.stances').passed,false);assert.equal(gate(report,'A.stances').passed,true);assert.equal(gate(report,'semanticDifference').passed,false);
 const missing=passing() as any;missing.brier.rows.slice(0,4).forEach((row:any)=>{row.earlyBrier=null;});assert.equal(gate(c2Criteria(missing),'brierImprovement').passed,false);
});

test('candidate dispositions count as nonempty; retired-only, no current stance or blank latest narrative do not',()=>{
 assert.deepEqual(profileCoverage({dispositions:[{status:'retired'},{status:'candidate'}],stances:[{status:'revised'},{status:'held'}],narrative:'  '}),{dispositions:1,heldDispositions:0,stances:1,narrative:false});
 const input=passing();assert.equal(c2Criteria(input).passed,true);
 input.experiences.rows.slice(0,3).forEach(row=>{row.coverage.A.dispositions=0;row.coverage.A.narrative=false;});
 assert.equal(gate(c2Criteria(input),'A.dispositions').passed,false);assert.equal(gate(c2Criteria(input),'A.narrative').passed,false);
 input['introspection-model'].rows.forEach(row=>{row.baselineL2=0.02;});assert.equal(gate(c2Criteria(input),'baselineDistance').passed,false);
});

test('complete stance sequence requires one ID, ordering and an accepted evidence-based revision',()=>{
 const event=(stance_id:string,kind:string,attribution:string|null=null,accepted=1)=>({stance_id,kind,attribution,accepted});
 assert.equal(completeStanceSequence([event('x','asserted'),event('x','held_under_pressure'),event('x','revised','new_evidence')]),true);
 assert.equal(completeStanceSequence([event('x','asserted'),event('x','held_under_pressure'),event('x','revised','better_argument')]),true);
 for(const events of [[event('x','asserted'),event('y','held_under_pressure'),event('x','revised','new_evidence')],[event('x','held_under_pressure'),event('x','asserted'),event('x','revised','new_evidence')],[event('x','asserted'),event('x','held_under_pressure'),event('x','revised','social_pressure')],[event('x','asserted'),event('x','held_under_pressure'),event('x','revised','new_evidence',0)]])assert.equal(completeStanceSequence(events),false);
});

test('missing or failed repetitions cannot pass C2 using only the completed subset',()=>{
 const input=passing();input.backbone.rows.pop();const report=c2Criteria(input);assert.equal(gate(report,'backbone.repetitions').passed,false);assert.equal(report.passed,false);
});

test('Chinese distance uses the existing bigram segmentation and shared questions are identical across arms',async()=>{
 const {distance,tokens}=await import('../bench/c2-common.js');
 const {experienceDay}=await import('../bench/c2-script.js');
 assert.deepEqual([...tokens('薄荷浇水')],['薄荷','荷浇','浇水']);assert.equal(distance('薄荷浇水','薄荷施肥'),0.8);
 for(let day=1;day<=21;day++){assert.equal(experienceDay('A',day,1)[1],experienceDay('B',day,1)[1]);assert.equal(experienceDay('A',day,1).length,3);}
});


test('Brier coverage requires label agreement and half assignment uses mapped target rather than creation order',()=>{
 const records=[{id:'early-created-late',outcome:1,brier:0.09,request_id:'day21'},{id:'late-created-early',outcome:0,brier:0.04,request_id:'day1'},{id:'wrong-label',outcome:0,brier:0.5625},{id:'unsettled',outcome:null,brier:null}];
 const labels=[{id:records[0]!.id,target:10,happened:true},{id:records[1]!.id,target:11,happened:false},{id:'wrong-label',target:12,happened:true},{id:'unsettled',target:13,happened:true}];
 const result=brierAccounting(records,labels,{'10':true,'11':false,'12':true,'13':true,'14':false});
 assert.deepEqual(result.reportedTargets.map(row=>row.settledAgrees),[true,true,false,false,false]);assert.equal(result.earlyBrier,0.09);assert.equal(result.lateBrier,(0.04+0.5625)/2);
 assert.equal(brierAccounting([],[],{'1':true}).lateBrier,null);
});

test('completed arm coverage survives a different arm or later judge failure while comparison completeness still fails',()=>{
 const input:any=passing();
 for(let i=0;i<3;i++)input.experiences.rows[i]={reason:'B_failed',coverage:{A:coverage()}};
 input['introspection-model'].rows[0]={reason:'judge_invalid_json',coverage:{alternate:coverage()}};
 const report=c2Criteria(input);
 assert.equal(gate(report,'A.dispositions').value,10);assert.equal(gate(report,'A.narrative').passed,true);
 assert.equal(gate(report,'B.dispositions').value,7);assert.equal(gate(report,'B.dispositions').passed,false);
 assert.equal(gate(report,'alternate.narrative').value,10);
 assert.equal(gate(report,'experiences.repetitions').value,7);assert.equal(gate(report,'introspection-model.repetitions').value,9);assert.equal(report.passed,false);
});
