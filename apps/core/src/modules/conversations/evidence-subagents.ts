import type { TurnChangeRecord } from '../changes/index.js';
import type { EvidenceFileEdit } from './evidence.js';

export type SubagentFileChangeEvidence = {
  readonly id: number;
  readonly agentId: string;
  readonly agentPath: string;
  readonly turnNumber: number;
  readonly originRequestId: string | null;
  readonly filePath: string;
  readonly toolName: string;
  readonly parentEntryId: number | null;
  readonly changedAt: number;
};

type MatchTrackedFileFn = (
  rawPath: string,
  turnChanges: TurnChangeRecord | undefined,
) => { path: string; displayPath: string };

/**
 * Ingests durable shared-workspace subagent file changes and shell observations scoped strictly
 * to `requestId` at their actual parent entry order (`parentEntryId`), so child edits and shell
 * mutations automatically invalidate earlier parent verifications.
 */
export function ingestSubagentFileChanges(params: {
  readonly subagentFileChanges: readonly SubagentFileChangeEvidence[] | undefined;
  readonly turnChanges: TurnChangeRecord | undefined;
  readonly matchTrackedFile: MatchTrackedFileFn;
  readonly shellStates: Map<string, string>;
  readonly filesEdited: EvidenceFileEdit[];
  readonly editOrders: Array<{ entryId: number }>;
}): void {
  const {
    subagentFileChanges,
    turnChanges,
    matchTrackedFile,
    shellStates,
    filesEdited,
    editOrders,
  } = params;
  const seenKeys = new Set<string>();
  for (const change of subagentFileChanges ?? []) {
    const key = `shared:${change.id}:${change.agentId}:${change.turnNumber}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    if (!change.filePath) {
      // Empty path represents a shell/process command with possible unknown effects.
      // A live or interrupted process has no proven last mutation boundary.
      editOrders.push({ entryId: change.parentEntryId ?? Number.MAX_SAFE_INTEGER });
      continue;
    }

    // When parent entry ordering is unavailable (`parentEntryId === null`), treat the edit
    // conservatively as occurring after any earlier parent verification in the turn.
    const effectiveEntryId = change.parentEntryId ?? Number.MAX_SAFE_INTEGER;
    const matched = matchTrackedFile(change.filePath, turnChanges);
    shellStates.delete(matched.path);
    filesEdited.push({
      path: matched.path,
      displayPath: matched.displayPath,
      toolName: 'subagent_edit',
      callId: key,
      entryId: effectiveEntryId,
      timestamp: change.changedAt,
      viaSubagent: true,
    });
    editOrders.push({ entryId: effectiveEntryId });
  }
}
