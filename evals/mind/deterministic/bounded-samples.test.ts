import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { boundedSampleParts } from '../bench/bounded-samples.js';

test('large raw samples and retries round-trip without truncation and remain below each JSON file limit',()=>{
 const sample={kind:'incompleteJson',original:'{"scene":"中文🌙"'+(' '.repeat(1000000)),retry:{raw:'\\\n\t"中文🌙'.repeat(130000)},reason:null};
 const parts=boundedSampleParts(sample,'fixture:1') as any[];assert.ok(parts.length>1);
 for(const part of parts){assert.ok(Buffer.byteLength(JSON.stringify([part],null,2)+'\n')<=900000);assert.equal(part.sampleId,'fixture:1');assert.equal(part.parts,parts.length);}
 const text=parts.sort((a,b)=>a.part-b.part).map(part=>part.jsonText).join('');assert.deepEqual(JSON.parse(text),sample);assert.equal(createHash('sha256').update(text).digest('hex'),parts[0].sha256);
});

test('small required samples keep their existing object format',()=>{
 const sample={kind:'missedSettlement',text:'合成原文'};assert.deepEqual(boundedSampleParts(sample,'fixture:2'),[sample]);
});
