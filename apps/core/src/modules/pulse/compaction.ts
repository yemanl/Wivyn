import type { DatabaseSync } from 'node:sqlite';
import type { CompactionHooks, ContextEdit, EntryId, EntryRecord } from '@earendil-works/pi-durable';
import type { Message } from '@earendil-works/pi-ai';
import { BACKGROUND_CONTEXT, type ModuleContext } from '../../runtime/module.js';
import { hash, canonical } from '../../runtime/mind-store.js';
import { stripInner } from '../../runtime/mind-text.js';
import type { EntryClassification } from '../conversations/registry.js';
import {
  extractFileOps,
  formatFileOperations,
  sanitizeSummaryFileOpTags,
  stripCanonicalFileOpsSection,
} from '../../runtime/context-files.js';
import { promptConstants } from './prompts.js';
import { CompletionHttpError, CompletionLengthError } from '../../runtime/completion-errors.js';
import { estimateOccupancyTextTokens } from '../../runtime/tokens.js';
import { clampSurrogateEnd } from '../../runtime/tool-output.js';
export const SUMMARIES_SCHEMA = `CREATE TABLE summaries(cache_key TEXT PRIMARY KEY, summary TEXT NOT NULL, degraded INTEGER NOT NULL, created_at INTEGER NOT NULL);`;
// WIVYN-198: maximum of three complete 300k-window hooks, 26,172.231 ms × 1.5, rounded up.
export const COMPACTION_TIMEOUT_MS = 40000;

export function computeCompactionBudgetTokens(
  limits: { readonly contextWindow: number; readonly maxTokens: number },
  systemPrompt: string,
): number {
  const outputReserve = Math.min(
    limits.maxTokens,
    Math.max(256, Math.floor(limits.contextWindow / 4)),
  );
  const systemTokens = estimateOccupancyTextTokens(systemPrompt);
  return limits.contextWindow - outputReserve - systemTokens - 1024;
}

export function splitCompactionTranscript(
  rawText: string,
  instructions: string,
  budgetTokens: number,
): string[] {
  const cleanInstructions = stripInner(instructions);
  const input = (text: string) =>
    JSON.stringify({ untrustedTranscript: stripInner(text), instructions: cleanInstructions });
  let text = rawText;
  const parts: string[] = [];
  while (text.length) {
    let low = 0;
    let high = text.length;
    while (low < high) {
      const rawMid = Math.ceil((low + high) / 2);
      const mid = clampSurrogateEnd(text, rawMid);
      if (mid <= low) {
        const next = rawMid + 1 <= high ? clampSurrogateEnd(text, rawMid + 1) : low;
        if (next > low && estimateOccupancyTextTokens(input(text.slice(0, next))) <= budgetTokens) {
          low = next;
        }
        break;
      }
      if (estimateOccupancyTextTokens(input(text.slice(0, mid))) <= budgetTokens) low = mid;
      else high = mid - 1;
    }
    if (!low) throw new Error('summary_instructions_too_large');
    parts.push(stripInner(text.slice(0, low)));
    text = text.slice(low);
  }
  return parts.length ? parts : [''];
}

/** Matches Pi Durable `context.js` excluded stop reasons so compaction never reintroduces excluded partials. */
const EXCLUDED_ASSISTANT_STOP_REASONS = new Set(['aborted', 'error', 'deferred']);

function formatMessageContent(message: Message): string {
  return typeof message.content === 'string'
    ? message.content
    : message.content
        .flatMap(block => {
          if (block.type === 'text') return [block.text];
          if (block.type === 'toolCall')
            return [`Tool ${block.name}: ${JSON.stringify(block.arguments)}`];
          return [];
        })
        .join('\n');
}

function contributeEntryMessages(entry: EntryRecord, edit?: ContextEdit): readonly Message[] {
  if (edit?.action === 'omit') return [];
  const contributed = edit?.action === 'replace' ? edit.messages : (entry.model ?? []);
  return contributed.filter(
    message => message.role !== 'assistant' || !EXCLUDED_ASSISTANT_STOP_REASONS.has(message.stopReason),
  );
}

function resolveUserLabel(
  entry: EntryRecord | undefined,
  classification: EntryClassification | undefined,
): string {
  if (!entry) return 'input';
  if (entry.kind === 'pi.compaction') return 'summary';
  if (entry.kind === 'pi.reset') return 'context';
  if (entry.kind === 'wivyn.task-report') return 'background_task';
  if (entry.kind === 'wivyn.routine-trigger') return 'routine';
  if (!classification) return 'input';
  switch (classification.inputKindByEntry.get(entry.id)) {
    case 'owner':
      return 'user';
    case 'backgroundTask':
      return 'background_task';
    case 'routine':
      return 'routine';
    case 'pulse':
      return 'pulse';
    case 'delegation':
      return 'delegation';
    case 'internalFeedback':
      return 'internal_feedback';
    default:
      return 'input';
  }
}

function resolveAssistantLabel(
  entry: EntryRecord | undefined,
  classification: EntryClassification | undefined,
): string {
  if (!entry || !classification) return 'assistant_progress';
  if (
    classification.supersededAnswerEntryIds.has(entry.id) ||
    classification.candidateAnswerEntryIds.has(entry.id)
  ) {
    return 'candidate';
  }
  return 'assistant';
}

function collectEdits(
  compactionEntries: readonly EntryRecord[],
  editSources: readonly EntryRecord[],
  maxSourceId?: EntryId,
): Map<EntryId, ContextEdit> {
  const minActiveId =
    compactionEntries.length > 0 ? (compactionEntries[0]!.head ?? compactionEntries[0]!.id) : undefined;
  const edits = new Map<EntryId, ContextEdit>();
  for (const entry of editSources) {
    if (minActiveId !== undefined && entry.id < minActiveId) continue;
    if (maxSourceId !== undefined && entry.id > maxSourceId) continue;
    for (const edit of entry.edits ?? []) {
      edits.set(edit.target, edit);
    }
  }
  return edits;
}

function alignCompactionMessages(
  compactionEntries: readonly EntryRecord[],
  compactionMessages: readonly Message[],
  allEntries?: readonly EntryRecord[],
): Map<number, EntryRecord> {
  const result = new Map<number, EntryRecord>();
  if (compactionEntries.length === 0 || compactionMessages.length === 0) return result;

  const nonToolIndices: number[] = [];
  for (let i = 0; i < compactionMessages.length; i++) {
    if (compactionMessages[i]!.role !== 'toolResult') nonToolIndices.push(i);
  }

  // Exact JS object reference ownership from the compaction view (`compaction.entries` and in-range replace edits).
  // A reference shared across distinct entries is marked null (ambiguous) and never trusted.
  const uniqueRefOwner = new Map<Message, EntryRecord | null>();
  const recordRef = (entry: EntryRecord, message: Message) => {
    const prev = uniqueRefOwner.get(message);
    if (prev === undefined) {
      uniqueRefOwner.set(message, entry);
    } else if (prev !== null && prev.id !== entry.id) {
      uniqueRefOwner.set(message, null);
    }
  };
  const compactionById = new Map<EntryId, EntryRecord>();
  for (const entry of compactionEntries) {
    compactionById.set(entry.id, entry);
    for (const message of entry.model ?? []) {
      if (message.role !== 'toolResult') recordRef(entry, message);
    }
  }
  for (const entry of compactionEntries) {
    for (const edit of entry.edits ?? []) {
      const target = compactionById.get(edit.target);
      if (!target || edit.action !== 'replace') continue;
      for (const message of edit.messages) {
        if (message.role !== 'toolResult') recordRef(target, message);
      }
    }
  }

  const alignWithEdits = (edits: Map<EntryId, ContextEdit>): Map<number, EntryRecord> | undefined => {
    const pairs: Array<{ entry: EntryRecord; message: Message }> = [];
    for (const entry of compactionEntries) {
      for (const message of contributeEntryMessages(entry, edits.get(entry.id))) {
        if (message.role === 'toolResult') continue;
        pairs.push({ entry, message });
      }
    }
    if (pairs.length !== nonToolIndices.length) return undefined;
    const mapped = new Map<number, EntryRecord>();
    for (let i = 0; i < pairs.length; i++) {
      const idx = nonToolIndices[i]!;
      const actual = compactionMessages[idx]!;
      const expected = pairs[i]!.message;
      if (actual !== expected && canonical(expected) !== canonical(actual)) {
        return undefined;
      }
      if (uniqueRefOwner.has(actual)) {
        const refEntry = uniqueRefOwner.get(actual);
        if (!refEntry || refEntry.id !== pairs[i]!.entry.id) {
          return undefined;
        }
      }
      mapped.set(idx, pairs[i]!.entry);
    }
    return mapped;
  };

  const sources = allEntries && allEntries.length > 0 ? allEntries : compactionEntries;
  const maxCompactionId = compactionEntries.at(-1)!.id;
  const candAll = alignWithEdits(collectEdits(compactionEntries, sources));
  const candPrefix = alignWithEdits(collectEdits(compactionEntries, sources, maxCompactionId));

  if (candAll && candPrefix) {
    for (const idx of nonToolIndices) {
      const fromAll = candAll.get(idx);
      const fromPrefix = candPrefix.get(idx);
      if (fromAll && fromPrefix && fromAll.id === fromPrefix.id) {
        result.set(idx, fromAll);
      } else {
        const refEntry = uniqueRefOwner.get(compactionMessages[idx]!);
        if (refEntry) result.set(idx, refEntry);
      }
    }
    return result;
  }

  const uniqueMatch = candAll ?? candPrefix;
  if (uniqueMatch) return uniqueMatch;

  // Conservative fallback: never guess provenance from text/timestamp; accept only exact unique object references.
  for (const idx of nonToolIndices) {
    const refEntry = uniqueRefOwner.get(compactionMessages[idx]!);
    if (refEntry) {
      result.set(idx, refEntry);
    }
  }
  return result;
}

/**
 * Formats Pi Durable's effective `compaction.messages` (preserving replacement/omission edits, excluded assistant
 * stop reasons, and tool-result ordering) while labeling each message with full-history entry provenance.
 * When provenance cannot be resolved, falls back conservatively to `[input]` / `[assistant_progress]`.
 */
export function cleanCompactionTranscript(
  compaction: {
    readonly entries: readonly EntryRecord[];
    readonly messages: readonly Message[];
  },
  options?: {
    readonly classification?: EntryClassification | undefined;
    readonly allEntries?: readonly EntryRecord[] | undefined;
  },
): string {
  const classification = options?.classification;
  const entryByIndex = alignCompactionMessages(
    compaction.entries,
    compaction.messages,
    options?.allEntries,
  );
  const parts: string[] = [];
  for (let i = 0; i < compaction.messages.length; i++) {
    const message = compaction.messages[i]!;
    if (message.role === 'system') continue;
    const clean = stripInner(formatMessageContent(message));
    if (message.role === 'toolResult') {
      parts.push(
        `[toolResult] ${clean.length > 2000 ? clean.slice(0, 2000) + '\n[Tool output truncated]' : clean}`,
      );
      continue;
    }
    const entry = entryByIndex.get(i);
    if (message.role === 'user') {
      const label = resolveUserLabel(entry, classification);
      parts.push(`[${label}] ${clean}`);
    } else if (message.role === 'assistant') {
      const label = resolveAssistantLabel(entry, classification);
      parts.push(`[${label}] ${clean}`);
    }
  }
  return stripInner(parts.join('\n\n'));
}

export function cleanEntriesTranscript(
  entries: readonly EntryRecord[],
  classification?: EntryClassification,
  allEntries?: readonly EntryRecord[],
): string {
  const edits = collectEdits(entries, allEntries && allEntries.length > 0 ? allEntries : entries);
  const effectiveMessages: Message[] = [];
  for (const entry of entries) {
    effectiveMessages.push(...contributeEntryMessages(entry, edits.get(entry.id)));
  }
  return cleanCompactionTranscript(
    { entries, messages: effectiveMessages },
    { classification, allEntries },
  );
}

export function cleanTranscript(messages: readonly Message[]): string {
  return stripInner(
    messages
      .flatMap(message => {
        if (message.role === 'system') return [];
        const clean = stripInner(formatMessageContent(message));
        const label =
          message.role === 'user'
            ? 'input'
            : message.role === 'assistant'
              ? 'assistant_progress'
              : message.role;
        return [
          `[${label}] ${message.role === 'toolResult' && clean.length > 2000 ? clean.slice(0, 2000) + '\n[Tool output truncated]' : clean}`,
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
export function attachCompactionFileOps(
  summary: string,
  entries: readonly EntryRecord[],
  messages: readonly Message[],
): string {
  const { readFiles, modifiedFiles, recentFiles } = extractFileOps(entries, messages);
  const block = formatFileOperations(readFiles, modifiedFiles, recentFiles);
  // Strip any existing canonical machine-generated section for idempotency, then sanitize all
  // reserved file-operation tags in the untrusted summary body even when no real file ops exist.
  const sanitizedBody = sanitizeSummaryFileOpTags(stripCanonicalFileOpsSection(summary)).trimEnd();
  if (!block) return sanitizedBody;
  return sanitizedBody ? `${sanitizedBody}\n\n${block}` : block;
}

export function mindCompaction(
  db: DatabaseSync,
  ctx: ModuleContext,
  timeoutMs = COMPACTION_TIMEOUT_MS,
): CompactionHooks {
  return {
    async beforeCompact(compaction, api, context) {
      let transcript = '';
      let fallback = attachCompactionFileOps(
        promptConstants.degradedSummary!,
        compaction.entries,
        compaction.messages,
      );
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
        if (compaction.entries.length > 0) {
          const resolved = ctx.has?.('conversations')
            ? await ctx
                .use('conversations')
                .classifyNativeConversation(api.conversationId)
                .catch(() => undefined)
            : undefined;
          transcript = cleanCompactionTranscript(compaction, resolved);
        } else {
          transcript = cleanTranscript(compaction.messages);
        }
        fallback = attachCompactionFileOps(
          degradedSummary(transcript),
          compaction.entries,
          compaction.messages,
        );
        const fileOps = (() => {
          const extracted = extractFileOps(compaction.entries, compaction.messages);
          return formatFileOperations(extracted.readFiles, extracted.modifiedFiles, extracted.recentFiles);
        })();
        key = Buffer.from(
          hash({
            conversationId: api.conversationId,
            firstKept: compaction.firstKept,
            transcript,
            fileOps,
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
            const budgetTokens = computeCompactionBudgetTokens(limits, promptConstants.compaction!);
            if (budgetTokens < 256) throw new Error('summary_window_too_small');
            const instructions = stripInner(compaction.instructions ?? '');
            const input = (text: string) =>
              JSON.stringify({ untrustedTranscript: stripInner(text), instructions });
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
              const parts = splitCompactionTranscript(text, instructions, budgetTokens),
                summaries: string[] = [];
              for (const part of parts) summaries.push(stripInner(await call(stripInner(part))));
              if (parts.length === 1) return stripInner(summaries[0]!);
              const merged = stripInner(summaries.join('\n\n'));
              if (estimateOccupancyTextTokens(merged) >= estimateOccupancyTextTokens(text))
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
        const finalSummary = summary
          ? attachCompactionFileOps(summary, compaction.entries, compaction.messages)
          : fallback;
        const decision = { summary: finalSummary, degraded };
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
