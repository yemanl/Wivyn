import test from 'node:test';
import assert from 'node:assert/strict';
import { forwardMeteredCompletion, type CompletionMeter } from '../bench/luna-stream.js';

test('luna usage is observed before forwarding DONE while HTTP EOF is still pending', async () => {
  const packet = { model: 'synthetic-λ', usage: { prompt_tokens: 100, completion_tokens: 10, completion_tokens_details: { reasoning_tokens: 3 } }, choices: [{ finish_reason: 'stop' }] };
  const bytes = new TextEncoder().encode(`data: ${JSON.stringify(packet)}\n\ndata: [DONE]\n\n`);
  const split = bytes.indexOf(0xce) + 1; // Split both the JSON line and a UTF-8 character.
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const upstream = new ReadableStream<Uint8Array>({ start(value) { controller = value; } });
  let deliver!: () => void;
  const delivered = new Promise<void>(resolve => { deliver = resolve; }), observed: CompletionMeter = {};
  let chunks = 0, capturedBeforeDelivery: CompletionMeter | undefined;
  const forwarding = forwardMeteredCompletion(upstream, () => { if (++chunks === 2) { capturedBeforeDelivery = { ...observed }; deliver(); } }, observed);
  controller.enqueue(bytes.slice(0, split)); controller.enqueue(bytes.slice(split));
  try {
    await delivered;
    assert.deepEqual(capturedBeforeDelivery, { reportedModel: 'synthetic-λ', inputTokens: 100, outputTokens: 10, reasoningTokens: 3, finishReason: 'stop', streamDone: true });
  } finally { controller.close(); await forwarding; }
});
