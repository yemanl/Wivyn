import type { EntryId } from '@earendil-works/pi-durable';
import type { TurnChangeRecord } from '../changes/index.js';
import type { EvidenceFileEdit, EvidenceSubagentConflict } from './evidence.js';

export type SubagentMergeEventEvidence = {
  readonly applicationCallId?: string;
  readonly agentPath?: string;
  readonly unknownEffects?: boolean;
  readonly source?: 'shared_workspace' | 'agent_branch' | 'merge';
  readonly agentId: string;
  readonly turnNumber: number;
  readonly appliedAfterEntryId: number | null;
  readonly appliedAt: number;
  readonly changedFiles: readonly string[];
  readonly mergedFiles: readonly string[];
  readonly conflictFiles: readonly string[];
  readonly stagedBranch: string | null;
};

type MatchTrackedFileFn = (
  rawPath: string,
  turnChanges: TurnChangeRecord | undefined,
) => { path: string; displayPath: string };

/**
 * Ingests durable subagent file-change and staged-branch-apply events scoped strictly to
 * `requestId` at their actual parent entry order (`appliedAfterEntryId`), covering both:
 * - Shared-workspace subagent file edits (`source === 'shared_workspace'`) recorded per edit so
 *   subsequent edits automatically invalidate earlier parent verifications (Risk 6).
 * - Explicit LayerFS `dry_run` branch applications (`source === 'agent_branch'`).
 */
export function ingestSubagentMergeEvents(params: {
  readonly subagentMergeEvents: readonly SubagentMergeEventEvidence[] | undefined;
  readonly resolutions: Map<string, number>;
  readonly firstEntryId: number;
  readonly turnChanges: TurnChangeRecord | undefined;
  readonly matchTrackedFile: MatchTrackedFileFn;
  readonly shellStates: Map<string, string>;
  readonly filesEdited: EvidenceFileEdit[];
  readonly editOrders: Array<{ entryId: number }>;
  readonly subagentConflicts: EvidenceSubagentConflict[];
}): void {
  const {
    subagentMergeEvents,
    firstEntryId,
    turnChanges,
    matchTrackedFile,
    shellStates,
    filesEdited,
    editOrders,
    subagentConflicts,
  } = params;
  const seenKeys = new Set<string>();
  for (const event of subagentMergeEvents ?? []) {
    const key = event.applicationCallId ?? `${event.agentId}:${event.turnNumber}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    const effectiveEntryId = event.appliedAfterEntryId ?? firstEntryId;
    if (event.unknownEffects) {
      // A live or interrupted process has no proven last mutation boundary.
      editOrders.push({ entryId: event.appliedAfterEntryId ?? Number.MAX_SAFE_INTEGER });
      continue;
    }
    const isSharedEdit = event.source === 'shared_workspace';
    const isBranchApply =
      !isSharedEdit && Boolean(event.applicationCallId) && event.source !== 'merge';
    const syntheticCallId = event.applicationCallId ?? `subagent:${key}`;

    if (!event.stagedBranch) {
      const touchedPaths = new Set<string>([...event.mergedFiles, ...event.changedFiles]);
      for (const rawPath of touchedPaths) {
        const matched = matchTrackedFile(rawPath, turnChanges);
        shellStates.delete(matched.path);
        if (isBranchApply) {
          params.resolutions.set(matched.path, effectiveEntryId);
        }
        filesEdited.push({
          path: matched.path,
          displayPath: matched.displayPath,
          toolName: isSharedEdit ? 'subagent_edit' : isBranchApply ? 'agent_branch' : 'wait_agent',
          callId: syntheticCallId,
          entryId: effectiveEntryId,
          timestamp: event.appliedAt,
          viaSubagent: true,
        });
        editOrders.push({ entryId: effectiveEntryId });
      }
    }

    if (event.conflictFiles.length > 0) {
      subagentConflicts.push({
        callId: syntheticCallId,
        entryId: effectiveEntryId,
        conflictFiles: [...event.conflictFiles],
        ...(event.stagedBranch ? { stagedBranch: event.stagedBranch } : {}),
      });
    }
  }
}

export function ingestSubagentToolResult(params: {
  readonly toolName: 'wait_agent' | 'agent_branch';
  readonly callId: string;
  readonly entryId: EntryId;
  readonly ts: number;
  readonly isError: boolean;
  readonly meta: { entryId: EntryId; arguments: Record<string, unknown> } | undefined;
  readonly details: Record<string, unknown> | undefined;
  readonly subagentMergeEvents: readonly SubagentMergeEventEvidence[] | undefined;
  readonly turnChanges: TurnChangeRecord | undefined;
  readonly matchTrackedFile: MatchTrackedFileFn;
  readonly stringArray: (value: unknown) => string[];
  readonly shellStates: Map<string, string>;
  readonly filesEdited: EvidenceFileEdit[];
  readonly editOrders: Array<{ entryId: number }>;
  readonly resolutions: Map<string, number>;
  readonly subagentConflicts: EvidenceSubagentConflict[];
}): void {
  const {
    toolName,
    callId,
    entryId,
    ts,
    isError,
    meta,
    details,
    subagentMergeEvents,
    turnChanges,
    matchTrackedFile,
    stringArray,
    shellStates,
    filesEdited,
    editOrders,
    resolutions,
    subagentConflicts,
  } = params;
  if (!details) return;

  // V2 `wait_agent` carries no file payload; durable shared-workspace edits & branch applies come from `subagentMergeEvents`.
  if (toolName === 'wait_agent') return;

  const isApply =
    typeof meta?.arguments.action === 'string'
      ? meta.arguments.action === 'apply'
      : details.action === 'apply';

  if (isApply && subagentMergeEvents?.some(event => event.applicationCallId === callId)) return;

  const stagedBranch = typeof details.branch === 'string' ? details.branch : undefined;

  if (!isError && isApply) {
    const appliedPaths = new Set<string>([
      ...stringArray(details.changedFiles),
      ...stringArray(details.mergedFiles),
    ]);
    for (const rawPath of appliedPaths) {
      const matched = matchTrackedFile(rawPath, turnChanges);
      shellStates.delete(matched.path);
      filesEdited.push({
        path: matched.path,
        displayPath: matched.displayPath,
        toolName: 'agent_branch',
        callId,
        entryId,
        timestamp: ts,
        viaSubagent: true,
      });
      editOrders.push({ entryId });
      resolutions.set(matched.path, meta?.entryId ?? 0);
    }
  }

  const conflicts = stringArray(details.conflictFiles);
  if (conflicts.length > 0) {
    subagentConflicts.push({
      callId,
      entryId,
      conflictFiles: conflicts,
      ...(stagedBranch ? { stagedBranch } : {}),
    });
  }
}
