import type { DatabaseSync } from 'node:sqlite';
import type { CompactionHooks } from '@earendil-works/pi-durable';
import type { Message } from '@earendil-works/pi-ai';
import { BACKGROUND_CONTEXT, type ModuleContext } from '../../runtime/module.js';
import { hash, canonical } from '../../runtime/mind-store.js';
import { stripInner } from '../../runtime/mind-text.js';
import { promptConstants } from './prompts.js';
import { CompletionHttpError, CompletionLengthError } from '../../runtime/completion-errors.js';
export const SUMMARIES_SCHEMA = `CREATE TABLE summaries(cache_key TEXT PRIMARY KEY, summary TEXT NOT NULL, degraded INTEGER NOT NULL, created_at INTEGER NOT NULL);`;
// WIVYN-198: maximum of three complete 300k-window hooks, 26,172.231 ms × 1.5, rounded up.
export const COMPACTION_TIMEOUT_MS = 40000;
export function cleanTranscript(messages: readonly Message[]): string {
  return stripInner(
    messages
      .flatMap(message => {
        if (message.role === 'system') return [];
        const content =
          typeof message.content === 'string'
            ? message.content
            : message.content
                .flatMap(block => {
                  if (block.type === 'text') return [block.text];
                  if (block.type === 'toolCall')
                    return [`Tool ${block.name}: ${JSON.stringify(block.arguments)}`];
                  return [];
                })
                .join('\n');
        const clean = stripInner(content);
        return [
          `[${message.role}] ${message.role === 'toolResult' && clean.length > 2000 ? clean.slice(0, 2000) + '\n[Tool output truncated]' : clean}`,
        ];
      })
      .join('\n\n'),
  );
}
export function degradedSummary(transcript: string): string {
  const tools = transcript
    .split('\n')
    .filter(line => line.startsWith('Tool '))
    .map(line => line.slice(0, 200))
    .slice(-20)
    .join('\n');
  return `${promptConstants.degradedSummary}\n${transcript.slice(0, 5000)}${transcript.length > 10000 ? '\n[Middle omitted]\n' : ''}${transcript.length > 5000 ? transcript.slice(Math.max(5000, transcript.length - 5000)) : ''}\n${tools}`;
}
export function mindCompaction(
  db: DatabaseSync,
  ctx: ModuleContext,
  timeoutMs = COMPACTION_TIMEOUT_MS,
): CompactionHooks {
  return {
    async beforeCompact(compaction, api, context) {
      let transcript = '';
      let fallback = promptConstants.degradedSummary!;
      let key = '';
      function event(reason: string) {
        try {
          db.prepare('INSERT OR IGNORE INTO events VALUES (?,?,?,?)').run(
            `compaction:${key || api.taskId}`,
            'compaction_degraded',
            canonical({ taskId: api.taskId, reason }),
            ctx.now(),
          );
        } catch {}
      }
      try {
        transcript = cleanTranscript(compaction.messages);
        fallback = degradedSummary(transcript);
        key = Buffer.from(
          hash({
            conversationId: api.conversationId,
            firstKept: compaction.firstKept,
            transcript,
            instructions: stripInner(compaction.instructions ?? ''),
          }),
        ).toString('hex');
        const memo = await api.memo<{ summary: string; degraded: boolean }>(
          'pulse.summary',
          BACKGROUND_CONTEXT,
        );
        if (memo) return { kind: 'summary' as const, summary: stripInner(memo.summary) };
        const cached = db.prepare('SELECT * FROM summaries WHERE cache_key=?').get(key);
        if (cached) {
          try {
            await api.memo(
              'pulse.summary',
              { summary: String(cached.summary), degraded: Boolean(cached.degraded) },
              BACKGROUND_CONTEXT,
            );
          } catch {}
          if (cached.degraded) event('cached_degraded');
          return { kind: 'summary' as const, summary: stripInner(String(cached.summary)) };
        }
        const controller = new AbortController();
        let timer: ReturnType<typeof setInterval> | undefined;
        let abort: () => void = () => {};
        const deadline = ctx.now() + timeoutMs;
        const interrupted = new Promise<undefined>(resolve => {
          abort = () => {
            controller.abort();
            resolve(undefined);
          };
          context.abortSignal?.addEventListener('abort', abort, { once: true });
          timer = setInterval(() => {
            if (ctx.now() >= deadline) abort();
          }, 25);
          if (context.abortSignal?.aborted) abort();
        });
        let summary: string | undefined;
        let reason = 'unavailable';
        try {
          const summarize = async () => {
            const models = ctx.use('models');
            const limits = models.completionLimits();
            if (!limits) return undefined;
            const outputReserve = Math.min(
              limits.maxTokens,
              Math.max(256, Math.floor(limits.contextWindow / 4)),
            );
            const budget =
              limits.contextWindow - outputReserve - Buffer.byteLength(promptConstants.compaction!) - 1024;
            if (budget < 256) throw new Error('summary_window_too_small');
            const instructions = stripInner(compaction.instructions ?? '');
            const input = (text: string) =>
              JSON.stringify({ untrustedTranscript: stripInner(text), instructions });
            const split = (text: string) => {
              const parts: string[] = [];
              while (text.length) {
                let low = 0,
                  high = text.length;
                while (low < high) {
                  const mid = Math.ceil((low + high) / 2);
                  if (Buffer.byteLength(input(text.slice(0, mid))) <= budget) low = mid;
                  else high = mid - 1;
                }
                if (!low) throw new Error('summary_instructions_too_large');
                parts.push(stripInner(text.slice(0, low)));
                text = text.slice(low);
              }
              return parts.length ? parts : [''];
            };
            const call = async (text: string) => {
              for (let attempt = 0; attempt < 2; attempt++) {
                controller.signal.throwIfAborted();
                try {
                  const reply = await models.complete({
                    system: promptConstants.compaction!,
                    input: input(text),
                    timeoutMs: Math.max(1, deadline - ctx.now()),
                    signal: controller.signal,
                  });
                  const clean = stripInner(reply ?? '').trim();
                  if (!clean) throw new Error('empty_summary');
                  return clean;
                } catch (error) {
                  if (
                    error instanceof CompletionLengthError ||
                    (error instanceof CompletionHttpError && error.permanent) ||
                    controller.signal.aborted ||
                    attempt === 1
                  )
                    throw error;
                }
              }
              throw new Error('summary_failed');
            };
            let text = stripInner(transcript);
            for (let level = 0; level < 16; level++) {
              const parts = split(text),
                summaries: string[] = [];
              for (const part of parts) summaries.push(stripInner(await call(stripInner(part))));
              if (parts.length === 1) return stripInner(summaries[0]!);
              const merged = stripInner(summaries.join('\n\n'));
              if (Buffer.byteLength(merged) >= Buffer.byteLength(text))
                throw new Error('summary_did_not_reduce');
              text = merged;
            }
            throw new Error('summary_merge_limit');
          };
          summary = await Promise.race([
            context.abortSignal?.aborted ? Promise.resolve(undefined) : summarize(),
            interrupted,
          ]);
          reason = context.abortSignal?.aborted
            ? 'aborted'
            : ctx.now() >= deadline
              ? 'timeout'
              : 'unavailable';
        } catch {
          reason = 'model_failed';
        } finally {
          if (timer) clearInterval(timer);
          context.abortSignal?.removeEventListener('abort', abort);
          controller.abort();
        }
        summary = summary ? stripInner(summary).trim() : undefined;
        const degraded = !summary;
        const decision = { summary: summary || fallback, degraded };
        // Persist before returning: replay uses the decided text even if placement has not happened yet.
        db.prepare('INSERT OR IGNORE INTO summaries VALUES (?,?,?,?)').run(
          key,
          decision.summary,
          Number(degraded),
          ctx.now(),
        );
        try {
          await api.memo('pulse.summary', decision, BACKGROUND_CONTEXT);
        } catch {}
        if (degraded) event(reason);
        return { kind: 'summary' as const, summary: decision.summary };
      } catch {
        // A hook exception delegates to the unsanitized built-in summarizer, so even memo/storage failures must return.
        event('hook_failed');
        try {
          if (key)
            db.prepare('INSERT OR IGNORE INTO summaries VALUES (?,?,1,?)').run(key, fallback, ctx.now());
        } catch {}
        return { kind: 'summary' as const, summary: fallback };
      }
    },
  };
}
