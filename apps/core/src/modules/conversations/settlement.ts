import type { ConversationId, EntryId, EntryRecord, Harness, TaskId } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT as context } from '../../runtime/module.js';
import { TurnEvidenceDoc, type TurnSettlementOverride } from './evidence.js';
import { FEEDBACK_ENTRY_KIND, FeedbackEntryDataSchema } from './registry.js';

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
    if (entry.kind !== FEEDBACK_ENTRY_KIND) continue;
    const parsed = FeedbackEntryDataSchema.safeParse(entry.data);
    if (!parsed.success) continue;
    const candId = parsed.data.candidateAnswerEntryId as EntryId;
    if (parsed.data.decision === 'aborted') {
      byAnswer.set(candId, 'cancelled');
    } else if (parsed.data.decision === 'failed' && !byAnswer.has(candId)) {
      byAnswer.set(candId, 'failed');
    }
  }
  return byAnswer;
}

export function createGenTaskSettlementResolver(harness: Harness | undefined) {
  const cache = new Map<TaskId, SettlementOverrideStatus | undefined>();
  return async (byTaskId: TaskId | undefined): Promise<SettlementOverrideStatus | undefined> => {
    if (!harness || byTaskId === undefined) return undefined;
    if (cache.has(byTaskId)) return cache.get(byTaskId);
    const genTask = await harness.getTask(byTaskId, context);
    let resolved: SettlementOverrideStatus | undefined;
    if (genTask?.state.status === 'terminal') {
      const outcomeStatus = genTask.state.outcome.status;
      if (outcomeStatus === 'aborted' || (outcomeStatus === 'faulted' && genTask.abortRequested)) {
        resolved = 'cancelled';
      } else if (outcomeStatus === 'faulted') {
        resolved = 'failed';
      }
    }
    cache.set(byTaskId, resolved);
    return resolved;
  };
}
