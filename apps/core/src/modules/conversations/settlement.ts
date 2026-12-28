import {
  DEFAULT_RESTART_LIMIT, defineEntry, GenerationTask, LiveDoc,
  type Conversation, type ConversationId, type Cursor, type EntryId, type EntryRecord, type Harness, type TaskId,
} from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT as context, type ModuleContext } from '../../runtime/module.js';
import { upsertSettlementOverride, TurnEvidenceDoc, type TurnSettlementOverride } from './evidence.js';
import { FEEDBACK_ENTRY_KIND, FeedbackEntryDataSchema } from './registry.js';

// Unlike other failures, Pi retains no terminal indication of a restart-limit
// cut. Keep its receipt in history even after the bounded evidence doc rolls over.
const RESTART_CUT = 'wivyn.restart-cut';
const RestartCutEntry = defineEntry<number>(RESTART_CUT);

export type SettlementOverrideStatus = 'cancelled' | 'failed';

export async function readSettlementOverrides(
  harness: Harness | undefined,
  conversationId: ConversationId,
): Promise<Map<EntryId, TurnSettlementOverride>> {
  const settlementByAnswerId = new Map<EntryId, TurnSettlementOverride>();
  if (!harness) return settlementByAnswerId;
  const evidenceDoc = await harness.snapshot(TurnEvidenceDoc, conversationId, context);
  for (const item of evidenceDoc?.settlements ?? []) {
    settlementByAnswerId.set(item.answerEntryId as EntryId, item);
  }
  return settlementByAnswerId;
}

export function collectFeedbackSettlements(
  entries: readonly EntryRecord[],
): Map<EntryId, SettlementOverrideStatus> {
  const byAnswer = new Map<EntryId, SettlementOverrideStatus>();
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (entry.kind === RESTART_CUT && typeof entry.data === 'number') {
      byAnswer.set(entry.data as EntryId, 'failed');
    }
    if (entry.kind !== FEEDBACK_ENTRY_KIND) continue;
    const parsed = FeedbackEntryDataSchema.safeParse(entry.data);
    if (!parsed.success) continue;
    const candId = parsed.data.candidateAnswerEntryId as EntryId;
    if (parsed.data.decision === 'aborted') {
      byAnswer.set(candId, 'cancelled');
    } else if ((parsed.data.decision === 'failed' ||
      (parsed.data.decision === 'continue' && parsed.data.producer === 'wivyn.completion-gate')) && !byAnswer.has(candId)) {
      byAnswer.set(candId, 'failed');
    }
  }
  return byAnswer;
}

// A completed generation loses its restart counter. Persist cuts while Pi is
// paused after open, before it can settle the inputs and publish onRunEnd.
export async function recordRestartCuts(ctx: ModuleContext) {
  const configured = ctx.harnessSettings?.().restartLimit;
  const limit = configured && configured >= 1 ? Math.floor(configured) : DEFAULT_RESTART_LIMIT;
  await ctx.harness().commit(async tx => {
    const cuts = new Map<ConversationId, EntryId>();
    let cursor: Cursor | undefined;
    do {
      const page = await tx.scanTasks({ kind: GenerationTask.definition.name, status: 'pending' }, 500, cursor);
      for (const task of page.items) {
        if ((task.restarts ?? 0) < limit || task.abortRequested) continue;
        const { run } = await tx.doc(LiveDoc, task.conversationId);
        if (run?.taskId !== task.id) continue;
        const answer = run.yield?.answer ?? run.afterRun?.summary?.answer;
        if (answer === undefined) continue;
        const doc = await tx.doc(TurnEvidenceDoc, task.conversationId);
        if (doc.settlements.some(item => item.answerEntryId === answer && item.reason === 'restart_limit')) continue;
        cuts.set(task.conversationId, answer);
        upsertSettlementOverride(doc, {
          answerEntryId: answer, requestId: null, status: 'failed', reason: 'restart_limit',
          source: 'run_cut', recordedAt: ctx.now(),
        });
      }
      cursor = page.next;
    } while (cursor);
    for (const [conversationId, answer] of cuts) {
      await tx.appendEntry(RestartCutEntry, conversationId, { data: answer });
    }
  }, context);
}

// Task and entry IDs share Pi's global creation order. Children created after
// the candidate are post-answer work, never tools from an earlier round.
export async function taskSettlements(conversation: Conversation, answers: readonly EntryRecord[]) {
  const byGeneration = new Map<TaskId, EntryId>();
  for (const answer of answers) if (answer.byTaskId !== undefined) byGeneration.set(answer.byTaskId, answer.id);
  const results = new Map<EntryId, SettlementOverrideStatus | undefined>();
  if (!byGeneration.size) return results;
  const first = Math.min(...byGeneration.keys());
  await conversation.commit(async tx => {
    let cursor: Cursor | undefined;
    do {
      const page = await tx.scanTasks({ conversationId: conversation.id, order: 'descending' }, 128, cursor);
      for (const task of page.items) {
        if (task.id < first) return;
        const parent = byGeneration.get(task.id);
        const child = task.owner !== undefined ? byGeneration.get(task.owner) : undefined;
        const id = parent ?? child;
        if (id === undefined || (child !== undefined && task.id <= id)) continue;
        if (task.state.status !== 'terminal') continue;
        const outcome = task.state.outcome;
        if (outcome.status === 'aborted' || (outcome.status === 'faulted' && task.abortRequested)) {
          results.set(id, 'cancelled');
        } else if (outcome.status !== 'completed' && results.get(id) !== 'cancelled') {
          results.set(id, 'failed');
        } else if (parent !== undefined && !results.has(id)) {
          results.set(id, undefined);
        }
      }
      cursor = page.next;
    } while (cursor);
  }, context);
  return results;
}

// Only cache immutable receipts. A new Harness after reopen starts empty.
const settled = new WeakMap<Harness, Map<EntryId, SettlementOverrideStatus | undefined>>();
export function settlementCache(harness?: Harness) {
  const cache = harness && settled.get(harness);
  if (cache) return cache;
  const created = new Map<EntryId, SettlementOverrideStatus | undefined>();
  if (harness) settled.set(harness, created);
  return created;
}
