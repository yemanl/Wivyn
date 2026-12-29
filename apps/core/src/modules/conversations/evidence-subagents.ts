import type { EntryId } from '@earendil-works/pi-durable';
import type { TurnChangeRecord } from '../changes/index.js';
import type { EvidenceFileEdit, EvidenceSubagentConflict } from './evidence.js';

export type SubagentMergeEventEvidence = {
  readonly applicationCallId?: string;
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
 * H15: Ingests durable subagent merge events scoped strictly to `requestId`, keyed by `(agentId, turnNumber)`
 * at their actual host application order (`appliedAfterEntryId`). Covers notification-only merges and
 * prevents repeated/cross-turn `wait_agent` calls from misattributing edits or invalidating verifications.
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
  const seenMergeKeys = new Set<string>();
  for (const event of subagentMergeEvents ?? []) {
    const mergeKey = event.applicationCallId ?? `${event.agentId}:${event.turnNumber}`;
    if (seenMergeKeys.has(mergeKey)) continue;
    seenMergeKeys.add(mergeKey);
    const effectiveEntryId = event.appliedAfterEntryId ?? firstEntryId;
    const syntheticCallId = event.applicationCallId ?? `subagent:${mergeKey}`;
    if (!event.stagedBranch) {
      const mergedPaths = new Set<string>([...event.mergedFiles, ...event.changedFiles]);
      for (const rawPath of mergedPaths) {
        const matched = matchTrackedFile(rawPath, turnChanges);
        shellStates.delete(matched.path);
        if (event.applicationCallId) params.resolutions.set(matched.path, effectiveEntryId);
        filesEdited.push({
          path: matched.path,
          displayPath: matched.displayPath,
          toolName: event.applicationCallId ? 'agent_branch' : 'wait_agent',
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

  const isRecord = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v);
  const isApply =
    toolName === 'agent_branch' &&
    (typeof meta?.arguments.action === 'string'
      ? meta.arguments.action === 'apply'
      : details.action === 'apply');

  if (isApply && subagentMergeEvents?.some(event => event.applicationCallId === callId)) return;

  const statusMap = isRecord(details.status) ? details.status : undefined;
  // H15: When durable `subagentMergeEvents` are supplied for a real `wait_agent` call (`details.status` present),
  // durable merge events are the single source of truth for subagent edits & conflicts.
  if (toolName === 'wait_agent' && subagentMergeEvents !== undefined && statusMap !== undefined) {
    return;
  }

  const stagedBranches = stringArray(details.stagedBranches);
  const topStaged =
    typeof details.stagedBranch === 'string' ? details.stagedBranch : stagedBranches[0];

  if (!isError) {
    const mergedPaths = new Set<string>();
    if (isApply) {
      for (const p of stringArray(details.changedFiles)) mergedPaths.add(p);
      for (const p of stringArray(details.mergedFiles)) mergedPaths.add(p);
    } else if (toolName === 'wait_agent') {
      if (statusMap) {
        for (const agentState of Object.values(statusMap)) {
          if (!isRecord(agentState) || agentState.status !== 'completed') continue;
          if (typeof agentState.stagedBranch === 'string') continue;
          for (const p of stringArray(agentState.mergedFiles)) mergedPaths.add(p);
          for (const p of stringArray(agentState.changedFiles)) mergedPaths.add(p);
        }
      } else if (!topStaged) {
        for (const p of stringArray(details.mergedFiles)) mergedPaths.add(p);
        for (const p of stringArray(details.changedFiles)) mergedPaths.add(p);
      }
    }
    for (const rawPath of mergedPaths) {
      const matched = matchTrackedFile(rawPath, turnChanges);
      shellStates.delete(matched.path);
      filesEdited.push({
        path: matched.path,
        displayPath: matched.displayPath,
        toolName,
        callId,
        entryId,
        timestamp: ts,
        viaSubagent: true,
      });
      editOrders.push({ entryId });
    }
    if (isApply) {
      for (const path of mergedPaths) {
        resolutions.set(matchTrackedFile(path, turnChanges).path, meta?.entryId ?? 0);
      }
    }
  }

  const conflictSet = new Set<string>(stringArray(details.conflictFiles));
  if (statusMap) {
    for (const agentState of Object.values(statusMap)) {
      if (!isRecord(agentState)) continue;
      for (const c of stringArray(agentState.conflictFiles)) conflictSet.add(c);
    }
  }
  if (conflictSet.size > 0) {
    subagentConflicts.push({
      callId,
      entryId,
      conflictFiles: [...conflictSet],
      ...(topStaged ? { stagedBranch: topStaged } : {}),
    });
  }
}
