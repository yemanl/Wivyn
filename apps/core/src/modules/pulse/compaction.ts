import type { DatabaseSync } from 'node:sqlite';
import type { CompactionHooks } from '@earendil-works/pi-durable';
import type { Message } from '@earendil-works/pi-ai';
import { BACKGROUND_CONTEXT, type ModuleContext } from '../../runtime/module.js';
import { hash, canonical } from '../../runtime/mind-store.js';
import { stripInner } from '../../runtime/mind-text.js';
import { promptConstants } from './prompts.js';
export const SUMMARIES_SCHEMA = `CREATE TABLE summaries(cache_key TEXT PRIMARY KEY, summary TEXT NOT NULL, degraded INTEGER NOT NULL, created_at INTEGER NOT NULL);`;
export const COMPACTION_TIMEOUT_MS = 30000;
export function cleanTranscript(messages: readonly Message[]): string {
  return stripInner(messages.flatMap(message => {
    if (message.role === 'system') return [];
    const content = typeof message.content === 'string' ? message.content : message.content.flatMap(block => {
      if (block.type === 'text') return [block.text];
      if (block.type === 'toolCall') return [`Tool ${block.name}: ${JSON.stringify(block.arguments)}`];
      return [];
    }).join('\n');
    return [`[${message.role}] ${content}`];
  }).join('\n\n'));
}
export function degradedSummary(transcript: string): string {
  const tools = transcript.split('\n').filter(line => line.startsWith('Tool ')).map(line => line.slice(0,200)).slice(-20).join('\n');
  return `${promptConstants.degradedSummary}\n${transcript.slice(0,5000)}${transcript.length > 10000 ? '\n[Middle omitted]\n' : ''}${transcript.length > 5000 ? transcript.slice(Math.max(5000,transcript.length-5000)) : ''}\n${tools}`;
}
export function mindCompaction(db: DatabaseSync, ctx: ModuleContext): CompactionHooks {
  return {
    async beforeCompact(compaction, api, context) {
      const transcript = cleanTranscript(compaction.messages);
      const fallback = degradedSummary(transcript);
      let key = '';
      function event(reason: string) {
        try { db.prepare('INSERT OR IGNORE INTO events VALUES (?,?,?,?)').run(`compaction:${key || api.taskId}`,'compaction_degraded',canonical({taskId:api.taskId,reason}),ctx.now()); } catch {}
      }
      try {
        key = Buffer.from(hash({ conversationId: api.conversationId, firstKept: compaction.firstKept, transcript, instructions: stripInner(compaction.instructions ?? '') })).toString('hex');
        const memo = await api.memo<{summary:string;degraded:boolean}>('pulse.summary',BACKGROUND_CONTEXT);
        if (memo) return { summary: memo.summary };
        const cached = db.prepare('SELECT * FROM summaries WHERE cache_key=?').get(key);
        if (cached) {
          try { await api.memo('pulse.summary',{summary:String(cached.summary),degraded:Boolean(cached.degraded)},BACKGROUND_CONTEXT); } catch {}
          if(cached.degraded)event('cached_degraded');
          return {summary:String(cached.summary)};
        }
        const controller = new AbortController();
        let timer: ReturnType<typeof setInterval> | undefined;
        let abort: () => void = () => {};
        const deadline = ctx.now() + COMPACTION_TIMEOUT_MS;
        const interrupted = new Promise<undefined>(resolve => {
          abort = () => {controller.abort();resolve(undefined);};
          context.abortSignal?.addEventListener('abort',abort,{once:true});
          timer=setInterval(()=>{if(ctx.now()>=deadline)abort();},25);
          if(context.abortSignal?.aborted)abort();
        });
        let summary: string | undefined;
        let reason = 'unavailable';
        try {
          const complete = context.abortSignal?.aborted ? Promise.resolve(undefined) : ctx.use('models').complete({ system: promptConstants.compaction!, input: JSON.stringify({untrustedTranscript:transcript,instructions:stripInner(compaction.instructions ?? '')}), maxTokens:4096,timeoutMs:COMPACTION_TIMEOUT_MS,signal:controller.signal });
          summary=await Promise.race([complete,interrupted]);
          reason = context.abortSignal?.aborted ? 'aborted' : ctx.now() >= deadline ? 'timeout' : 'unavailable';
        } catch { reason='model_failed'; }
        finally { if(timer)clearInterval(timer);context.abortSignal?.removeEventListener('abort',abort);controller.abort(); }
        summary = summary ? stripInner(summary).trim() : undefined;
        const degraded = !summary;
        const decision = {summary:summary || fallback,degraded};
        // Persist before returning: replay uses the decided text even if placement has not happened yet.
        db.prepare('INSERT OR IGNORE INTO summaries VALUES (?,?,?,?)').run(key,decision.summary,Number(degraded),ctx.now());
        try { await api.memo('pulse.summary',decision,BACKGROUND_CONTEXT); } catch {}
        if(degraded)event(reason);
        return {summary:decision.summary};
      } catch {
        // A hook exception delegates to the unsanitized built-in summarizer, so even memo/storage failures must return.
        event('hook_failed');
        try {if(key)db.prepare('INSERT OR IGNORE INTO summaries VALUES (?,?,1,?)').run(key,fallback,ctx.now());} catch {}
        return {summary:fallback};
      }
    },
  };
}
