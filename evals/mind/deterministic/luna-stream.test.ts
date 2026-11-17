import test from 'node:test';
import assert from 'node:assert/strict';
import { forwardMeteredCompletion, type CompletionMeter } from '../bench/luna-stream.js';

test('luna usage is observed before forwarding DONE while HTTP EOF is still pending', async () => {
  const packet = { model: 'synthetic-λ', usage: { prompt_tokens: 100, completion_tokens: 10, completion_tokens_details: { reasoning_tokens: 3 } }, choices: [{ finish_reason: 'stop' }] };
  const bytes = new TextEncoder().encode(`data: ${JSON.stringify(packet)}\n\ndata: [DONE]\n\n`);
  const split = bytes.indexOf(0xce) + 1; // Split both the JSON line and a UTF-8 character.
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let cancelled=false;
  const upstream = new ReadableStream<Uint8Array>({ start(value) { controller = value; },cancel(){cancelled=true;} });
  let deliver!: () => void;
  const delivered = new Promise<void>(resolve => { deliver = resolve; }), observed: CompletionMeter = {};
  let chunks = 0, capturedBeforeDelivery: CompletionMeter | undefined;
  const forwarding = forwardMeteredCompletion(upstream, () => { if (++chunks === 2) { capturedBeforeDelivery = { ...observed }; deliver(); } }, observed);
  controller.enqueue(bytes.slice(0, split)); controller.enqueue(bytes.slice(split));
  try {
    await delivered;
    assert.deepEqual(capturedBeforeDelivery, { reportedModel: 'synthetic-λ', inputTokens: 100, outputTokens: 10, reasoningTokens: 3, finishReason: 'stop', streamDone: true });
  } finally { if(!cancelled)controller.close(); await forwarding; }
  assert.equal(cancelled,true);
});

test('DONE completes forwarding even if upstream cancellation never resolves',async()=>{
 let cancelled=false;
 const body=new ReadableStream<Uint8Array>({start(controller){controller.enqueue(new TextEncoder().encode('data: {"usage":{"prompt_tokens":12,"completion_tokens":3}}\n\ndata: [DONE]\n\n'));},cancel(){cancelled=true;return new Promise(()=>{});}});
 const meter:CompletionMeter={};
 await forwardMeteredCompletion(body,()=>{},meter);
 assert.equal(cancelled,true);assert.equal(meter.inputTokens,12);assert.equal(meter.outputTokens,3);assert.equal(meter.streamDone,true);
});

test('abort releases a pending read without awaiting upstream cancellation or inventing DONE',async()=>{
 let delivered!:()=>void,cancelled=false;const seen=new Promise<void>(resolve=>{delivered=resolve;});
 const source='data: {"choices":[{"delta":{"content":"{\\\"scene\\\":"}}]}\n\n';
 const body=new ReadableStream<Uint8Array>({start(controller){controller.enqueue(new TextEncoder().encode(source));},cancel(){cancelled=true;return new Promise(()=>{});}});
 const controller=new AbortController(),meter:CompletionMeter={},chunks:Uint8Array[]=[];
 const completion=forwardMeteredCompletion(body,chunk=>{chunks.push(chunk);delivered();},meter,undefined,controller.signal);
 await seen;controller.abort();await assert.rejects(completion,{name:'AbortError'});
 assert.equal(cancelled,true);assert.equal(meter.streamDone,undefined);assert.equal(new TextDecoder().decode(Buffer.concat(chunks)),source);assert.equal(meter.inputTokens,undefined);
});
