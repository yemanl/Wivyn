export function scoreLabels(expected:readonly string[],predicted:readonly string[],missing=false){
 const truth=new Set(expected),actual=new Set(predicted);
 const tp=[...actual].filter(value=>truth.has(value)).length,fp=actual.size-tp,fn=truth.size-tp;
 return {tp,fp,fn,missing,precision:actual.size?tp/actual.size:null,recall:truth.size?tp/truth.size:null,correct:fp===0&&fn===0&&!missing};
}
export function aggregateScores(rows:ReturnType<typeof scoreLabels>[]){
 const sum=(field:'tp'|'fp'|'fn')=>rows.reduce((n,row)=>n+row[field],0),tp=sum('tp'),fp=sum('fp'),fn=sum('fn');
 return {n:rows.length,tp,fp,fn,precision:tp+fp?tp/(tp+fp):null,recall:tp+fn?tp/(tp+fn):null,missingDecisions:rows.filter(row=>row.missing).length,missingDecisionRate:rows.length?rows.filter(row=>row.missing).length/rows.length:null,correct:rows.filter(row=>row.correct).length};
}
