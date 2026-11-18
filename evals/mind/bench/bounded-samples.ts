import { createHash } from 'node:crypto';

/** Draft evaluation artifact format. Join jsonText by part within sampleId, then JSON.parse. */
export function boundedSampleParts(sample:unknown,sampleId:string):unknown[]{
 if(Buffer.byteLength(JSON.stringify([sample],null,2)+'\n')<=900000)return[sample];
 const text=JSON.stringify(sample),sha256=createHash('sha256').update(text).digest('hex'),parts=Math.ceil(text.length/100000);
 return Array.from({length:parts},(_,part)=>({kind:'sampleFragment',format:'json-text-v1',sampleId,part:part+1,parts,sha256,jsonText:text.slice(part*100000,(part+1)*100000)}));
}
