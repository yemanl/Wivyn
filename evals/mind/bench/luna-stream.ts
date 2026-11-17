export type CompletionMeter = { startedAt?: number; firstTokenMs?: number; firstTextMs?: number; finishMs?: number; reportedModel?: string; inputTokens?: number; outputTokens?: number; reasoningTokens?: number | null; finishReason?: string; streamDone?: boolean };

/** Observe complete SSE lines before the client sees DONE, without waiting for HTTP EOF. */
export async function forwardMeteredCompletion(body: ReadableStream<Uint8Array> | null, send: (chunk: Uint8Array) => void, observed: CompletionMeter, packetObserver?: (packet: any) => void, signal?:AbortSignal) {
  let pending = ''; const decoder = new TextDecoder();
  function observe(line: string) {
    if (!line.startsWith('data:')) return;
    if (line.slice(5).trim() === '[DONE]') { observed.streamDone = true; return; }
    try {
      const packet = JSON.parse(line.slice(5));
      packetObserver?.(packet);
      if (packet.model) observed.reportedModel = packet.model;
      if (packet.usage) { observed.inputTokens = packet.usage.prompt_tokens; observed.outputTokens = packet.usage.completion_tokens; observed.reasoningTokens = packet.usage.completion_tokens_details?.reasoning_tokens ?? null; }
      for (const choice of packet.choices ?? []) {
        const elapsed = observed.startedAt === undefined ? undefined : performance.now() - observed.startedAt;
        const delta = choice.delta ?? {};
        if (elapsed !== undefined && (delta.content || delta.reasoning_content || delta.reasoning)) observed.firstTokenMs ??= elapsed;
        if (elapsed !== undefined && typeof delta.content === 'string' && delta.content.length) observed.firstTextMs ??= elapsed;
        if (choice.finish_reason) { observed.finishReason = choice.finish_reason; if (elapsed !== undefined) observed.finishMs ??= elapsed; }
      }
    } catch {}
  }
  if (body) {
    const reader=body.getReader();
    // Cancel closes pending reads immediately; an upstream cancel hook may never resolve.
    const cancel=()=>{void reader.cancel().catch(()=>{});};
    signal?.addEventListener('abort',cancel,{once:true});if(signal?.aborted)cancel();
    try{
      while(true){
        const part=await reader.read();if(part.done)break;const chunk=part.value;
        pending += decoder.decode(chunk, { stream: true });
        let end: number; while ((end = pending.indexOf('\n')) >= 0) { observe(pending.slice(0, end)); pending = pending.slice(end + 1); }
        send(chunk);
        if(observed.streamDone){cancel();break;}
      }
    }finally{signal?.removeEventListener('abort',cancel);reader.releaseLock();}
  }
  observe(pending + decoder.decode());
  if(signal?.aborted&&!observed.streamDone)throw signal.reason??new Error('evaluation_stream_aborted');
}
