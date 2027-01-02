import { errorCode, ModuleError, type RewindMode } from '@wivyn/protocol';
import type { ObservedFileState } from '../../runtime/file-observe.js';
import type { TurnRef } from '../../runtime/mind.js';
import { defineDoc } from '../../runtime/module.js';

export type JournalStep = {
  path: string;
  action: 'restore' | 'delete';
  blobHash?: string;
  mode?: number;
  /** Disk state verified when the journal was created, used to prevent blind overwrites on crash replay. */
  expectedCurrent?: ObservedFileState;
  applied: boolean;
};

export type JournalEntry = {
  operationId: string;
  conversationId: string;
  requestId: string;
  forkTitle: string;
  forkedConversationId: string;
  mode: RewindMode;
  eraseMind: boolean;
  undoneTurns: TurnRef[];
  afterApplied: number;
  steps: JournalStep[];
  restored: string[];
  deleted: string[];
  skipped: string[];
  status: 'pending' | 'completed' | 'failed';
  failedReason?: string;
};

const MAX_JOURNAL_ENTRIES = 100;

export const PERMANENT_RECOVERY_ERRORS = new Set([
  'unknown_conversation',
  'unknown_request',
  'missing_baseline_blob',
  'untrackable_rewind_path',
  'unknown_rewind_operation',
  'conversation_archived',
  'rewind_disk_state_changed',
]);

export function failedJournalError(reason: string | undefined): ModuleError {
  return new ModuleError(reason && PERMANENT_RECOVERY_ERRORS.has(reason) ? reason : 'rewind_recovery_failed');
}

export function recoveryErrorCode(error: unknown): string {
  if (error instanceof ModuleError) return error.code;
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
    return error.code;
  }
  return errorCode(error, error instanceof Error ? error.name : 'Error');
}

export function pruneFinishedJournalEntries(entries: JournalEntry[], keepOperationId?: string): void {
  if (entries.length <= MAX_JOURNAL_ENTRIES) return;
  const removable = entries.length - MAX_JOURNAL_ENTRIES;
  let removed = 0;
  for (let idx = 0; idx < entries.length && removed < removable; idx++) {
    if (entries[idx]!.status !== 'pending' && entries[idx]!.operationId !== keepOperationId) {
      entries.splice(idx, 1);
      idx--;
      removed++;
    }
  }
}

export const RewindJournalDoc = defineDoc<{ entries: JournalEntry[] }>({
  kind: 'wivyn.rewind-journal',
  version: 1,
  scope: 'session',
  initial: () => ({ entries: [] }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 50,
});
