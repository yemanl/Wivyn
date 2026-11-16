export type CompletionMeter = { reportedModel?: string; inputTokens?: number; outputTokens?: number; reasoningTokens?: number | null; finishReason?: string; streamDone?: boolean };

/** Observe complete SSE lines before the client sees DONE, without waiting for HTTP EOF. */
export async function forwardMeteredCompletion(body: ReadableStream<Uint8Array> | null, send: (chunk: Uint8Array) => void, observed: CompletionMeter) {
  let pending = ''; const decoder = new TextDecoder();
  function observe(line: string) {
    if (!line.startsWith('data:')) return;
    if (line.slice(5).trim() === '[DONE]') { observed.streamDone = true; return; }
    try {
      const packet = JSON.parse(line.slice(5));
      if (packet.model) observed.reportedModel = packet.model;
      if (packet.usage) { observed.inputTokens = packet.usage.prompt_tokens; observed.outputTokens = packet.usage.completion_tokens; observed.reasoningTokens = packet.usage.completion_tokens_details?.reasoning_tokens ?? null; }
      for (const choice of packet.choices ?? []) if (choice.finish_reason) observed.finishReason = choice.finish_reason;
    } catch {}
  }
  if (body) for await (const chunk of body) {
    pending += decoder.decode(chunk, { stream: true });
    let end: number; while ((end = pending.indexOf('\n')) >= 0) { observe(pending.slice(0, end)); pending = pending.slice(end + 1); }
    send(chunk);
  }
  observe(pending + decoder.decode());
}
