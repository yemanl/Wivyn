import type { EntryId } from '@earendil-works/pi-durable';
import {
  commandDigestOf,
  parseCodemodeNestedEvidence,
  parseCodemodeNestedEvidenceMeta,
} from '../../runtime/codemode-evidence.js';
import type { TurnChangeRecord } from '../changes/index.js';
import type {
  EvidenceFileEdit,
  EvidenceSourceRead,
  EvidenceVerificationRun,
} from './evidence.js';

export type EditOrderEntry = {
  readonly entryId: number;
  readonly parentKey?: string;
  readonly endSeq?: number;
  readonly orderAmbiguous?: boolean;
};

export type VerificationOrderEntry = {
  readonly parentKey?: string;
  readonly startSeq?: number;
  readonly orderAmbiguous?: boolean;
};

/**
 * Shared process launch metadata used by BOTH direct and nested `process_start`/`process_output`
 * ingestion paths so cross-script process verification retains exact launch ordering and command
 * identity (M4).
 */
export type ProcessLaunchRecord = {
  readonly callId: string;
  readonly name: string;
  readonly arguments: Record<string, unknown>;
  readonly entryId: EntryId;
  readonly timestamp: number;
  readonly order?: VerificationOrderEntry | undefined;
  readonly commandEligibleForCheck?: boolean | undefined;
  readonly commandMatchesKnownCheck?: boolean | undefined;
  readonly commandDigest?: string | undefined;
  readonly commandTruncated?: boolean | undefined;
};

export type CodemodeEvidenceIngestContext = {
  readonly entryId: number;
  readonly callId: string;
  readonly isError: boolean;
  readonly metaEntryId: number | null;
  readonly fallbackTimestamp: number;
  readonly details: Record<string, unknown> | undefined;
  readonly ownerMessage: string;
  readonly required: string[];
  readonly requiredDigests: ReadonlyMap<string, string>;
  readonly turnChanges: TurnChangeRecord | undefined;
  readonly seenNestedExecutionIds: Set<string>;
  readonly filesEdited: EvidenceFileEdit[];
  readonly editOrders: EditOrderEntry[];
  readonly verifications: EvidenceVerificationRun[];
  readonly verificationOrders: Map<EvidenceVerificationRun, VerificationOrderEntry>;
  readonly verificationCommandKeys: Map<EvidenceVerificationRun, string>;
  readonly attempts: Map<string, EvidenceVerificationRun>;
  readonly processes: Map<string, ProcessLaunchRecord>;
  readonly sourcesRead: EvidenceSourceRead[];
  readonly shellStates: Map<string, string>;
  readonly resolutions: Map<string, number>;
  readonly markUnknownEffects: () => void;
  readonly sourceReadTools: ReadonlySet<EvidenceSourceRead['toolName']>;
  readonly matchTrackedFile: (rawPath: string) => { path: string; displayPath: string };
  readonly parseExitCodeFromText: (text: string) => number | null;
  readonly classifyCommandKind: (
    command: string,
    ownerMessage: string,
    hasFileEditsSoFar: boolean,
    required: string[],
    preTruncation?: {
      readonly commandEligibleForCheck?: boolean | undefined;
      readonly commandMatchesKnownCheck?: boolean | undefined;
      readonly commandDigest?: string | undefined;
      readonly commandTruncated?: boolean | undefined;
      readonly requiredDigests?: ReadonlyMap<string, string> | undefined;
    },
  ) => 'verification' | 'probe' | 'command';
  readonly extractSourceTarget: (
    toolName: EvidenceSourceRead['toolName'],
    args: Record<string, unknown>,
  ) => string;
  readonly stringArray: (value: unknown) => string[];
};

/**
 * Ingests `details.nestedEvidence` and `details.nestedEvidenceMeta` from a settled `codemode`
 * `pi.tool-result` entry in deterministic execution order:
 * - Deduplicates by execution-specific identity (`executionId` / `<entryId>:<nestedCallId>`) so
 *   reused provider call IDs in later rounds are never dropped while replays count strictly once (H2).
 * - Preserves actual durable start/end ordering and conservatively marks missing/ambiguous order as
 *   `orderAmbiguous: true` (H3).
 * - Uses pre-truncation command classification and authoritative `nestedEvidenceMeta` so truncation
 *   can never forge a passing verification or erase edits (H4).
 * - Preserves incomplete-evidence markers on failed/aborted/truncated runs (H5).
 * - Records process launches in the unified `processes` map shared with direct `process_output` (M4).
 */
export function ingestCodemodeNestedEvidence(ctx: CodemodeEvidenceIngestContext): void {
  const nestedList = parseCodemodeNestedEvidence(ctx.details?.nestedEvidence);
  const meta = parseCodemodeNestedEvidenceMeta(ctx.details?.nestedEvidenceMeta);
  const fallbackParentKey = meta?.parentTaskId ?? `entry:${ctx.entryId}:${ctx.callId}`;

  if (meta?.parentTaskId) {
    const key = 'parent:' + meta.parentTaskId;
    if (ctx.seenNestedExecutionIds.has(key)) return;
    ctx.seenNestedExecutionIds.add(key);
  }
  let observedEditInThisScript = false;

  for (const nested of nestedList) {
    const dedupKey = nested.executionId ?? `entry:${ctx.entryId}:${nested.nestedCallId}`;
    if (ctx.seenNestedExecutionIds.has(dedupKey)) continue;
    ctx.seenNestedExecutionIds.add(dedupKey);

    const parentKey = nested.parentTaskId ?? fallbackParentKey;
    const orderAmbiguous =
      nested.orderAmbiguous === true ||
      nested.startSeq === undefined ||
      nested.endSeq === undefined;
    const startSeq = orderAmbiguous ? undefined : nested.startSeq;
    const endSeq = orderAmbiguous ? undefined : nested.endSeq;
    const nestedTs = nested.timestamp || ctx.fallbackTimestamp;

    if ((nested.toolName === 'apply_patch' || nested.toolName === 'write' || nested.toolName === 'edit') && !nested.isError) {
      observedEditInThisScript = true;
      let rawPaths: string[] = [];
      if (nested.toolName === 'apply_patch' && typeof nested.arguments.paths === 'string') {
        try {
          const parsed = JSON.parse(nested.arguments.paths) as unknown;
          if (Array.isArray(parsed)) {
            rawPaths = parsed.filter((p): p is string => typeof p === 'string' && p.trim().length > 0);
          }
        } catch {
          rawPaths = [];
        }
      }
      if (rawPaths.length === 0) {
        const fallback =
          nested.arguments.path ?? nested.arguments.file_path ?? nested.arguments.filePath ?? '(path unavailable)';
        rawPaths = [fallback];
      }
      for (const rawPath of rawPaths) {
        const matched = ctx.matchTrackedFile(rawPath);
        ctx.filesEdited.push({
          path: matched.path,
          displayPath: matched.displayPath,
          toolName: nested.toolName,
          callId: nested.nestedCallId,
          entryId: ctx.entryId,
          timestamp: nestedTs,
          viaSubagent: false,
        });
        ctx.shellStates.delete(matched.path);
        ctx.resolutions.set(matched.path, ctx.metaEntryId ?? 0);
      }
      ctx.editOrders.push({
        entryId: ctx.entryId,
        parentKey,
        ...(endSeq !== undefined ? { endSeq } : {}),
        ...(orderAmbiguous ? { orderAmbiguous: true } : {}),
      });
      continue;
    }

    if (nested.toolName === 'bash') {
      const command = (nested.arguments.command ?? '').trim();
      const parsedCode =
        nested.exitCode ?? (nested.isError ? ctx.parseExitCodeFromText(nested.outputSnippet) : null);
      const exitCode = parsedCode ?? (nested.isError ? 1 : 0);
      const exitStatus: 'passed' | 'failed' = nested.isError || exitCode !== 0 ? 'failed' : 'passed';
      const kind = ctx.classifyCommandKind(
        command,
        ctx.ownerMessage,
        ctx.filesEdited.length > 0,
        ctx.required,
        {
          commandEligibleForCheck: nested.commandEligibleForCheck,
          commandMatchesKnownCheck: nested.commandMatchesKnownCheck,
          commandDigest: nested.commandDigest,
          commandTruncated: nested.commandTruncated,
          requiredDigests: ctx.requiredDigests,
        },
      );
      const run: EvidenceVerificationRun = {
        callId: nested.nestedCallId,
        toolName: 'bash',
        startEntryId: ctx.metaEntryId,
        command,
        entryId: ctx.entryId,
        timestamp: nestedTs,
        exitStatus,
        exitCode,
        kind,
      };
      ctx.verifications.push(run);
      ctx.verificationOrders.set(run, {
        parentKey,
        ...(startSeq !== undefined ? { startSeq } : {}),
        ...(orderAmbiguous ? { orderAmbiguous: true } : {}),
      });
      ctx.verificationCommandKeys.set(
        run,
        nested.commandDigest ?? commandDigestOf(command),
      );
      ctx.attempts.set(dedupKey, run);

      const failureObs = ctx.turnChanges?.shellFailures?.find(
        item => typeof nested.nestedTaskId === 'string' && item.taskId === nested.nestedTaskId,
      );
      const changed = new Set<string>([
        ...ctx.stringArray(failureObs?.observedChanges),
        ...(nested.observedChanges ?? []),
      ]);
      const states = failureObs?.fileStates ?? nested.fileStates;
      if (Array.isArray(states)) {
        for (const state of states) {
          const prior = ctx.shellStates.get(state.path);
          if (prior !== undefined && prior !== state.fingerprint) changed.add(state.path);
          ctx.shellStates.set(state.path, state.fingerprint);
        }
      }
      for (const path of changed) {
        observedEditInThisScript = true;
        ctx.filesEdited.push({
          ...ctx.matchTrackedFile(path),
          toolName: 'bash',
          callId: nested.nestedCallId,
          entryId: ctx.entryId,
          timestamp: nestedTs,
          viaSubagent: false,
        });
        ctx.editOrders.push({
          entryId: ctx.entryId,
          parentKey,
          ...(endSeq !== undefined ? { endSeq } : {}),
          ...(orderAmbiguous ? { orderAmbiguous: true } : {}),
        });
      }
      if (nested.observedChangesTruncated) {
        observedEditInThisScript = true;
        ctx.markUnknownEffects();
        ctx.editOrders.push({
          entryId: ctx.entryId,
          parentKey,
          ...(endSeq !== undefined ? { endSeq } : {}),
          ...(orderAmbiguous ? { orderAmbiguous: true } : {}),
        });
      }
      continue;
    }

    if (nested.toolName === 'process_start' || nested.toolName === 'process_output' || nested.toolName === 'write_stdin') {
      const procId =
        nested.toolName === 'process_start' ? nested.processDetails?.id : nested.arguments.id;
      const startOrder: VerificationOrderEntry = {
        parentKey,
        ...(startSeq !== undefined ? { startSeq } : {}),
        ...(orderAmbiguous ? { orderAmbiguous: true } : {}),
      };
      if (nested.toolName === 'process_start' && !nested.isError && typeof procId === 'string') {
        ctx.processes.set(procId, {
          callId: dedupKey,
          name: 'process_start',
          arguments: nested.arguments,
          entryId: (ctx.metaEntryId ?? ctx.entryId) as EntryId,
          timestamp: nestedTs,
          order: startOrder,
          commandEligibleForCheck: nested.commandEligibleForCheck,
          commandMatchesKnownCheck: nested.commandMatchesKnownCheck,
          commandDigest: nested.commandDigest,
          commandTruncated: nested.commandTruncated,
        });
      }
      const start: ProcessLaunchRecord | undefined =
        nested.toolName === 'process_start'
          ? {
              callId: dedupKey,
              name: 'process_start',
              arguments: nested.arguments,
              entryId: (ctx.metaEntryId ?? ctx.entryId) as EntryId,
              timestamp: nestedTs,
              order: startOrder,
              commandEligibleForCheck: nested.commandEligibleForCheck,
              commandMatchesKnownCheck: nested.commandMatchesKnownCheck,
              commandDigest: nested.commandDigest,
              commandTruncated: nested.commandTruncated,
            }
          : typeof procId === 'string'
            ? ctx.processes.get(procId)
            : undefined;
      const command = typeof start?.arguments.command === 'string' ? start.arguments.command.trim() : '';
      const exitCode = nested.exitCode;
      const pd = nested.processDetails;
      const commandMatches =
        nested.toolName === 'process_start' ||
        (procId === pd?.id &&
          (start?.commandDigest ?? commandDigestOf(command)) === nested.commandDigest);
      const passed =
        pd?.status === 'exited' &&
        exitCode === 0 &&
        !pd.signal &&
        Boolean(start) &&
        commandMatches;
      const preTruncation = {
        commandEligibleForCheck: start?.commandEligibleForCheck ?? nested.commandEligibleForCheck,
        commandMatchesKnownCheck: start?.commandMatchesKnownCheck ?? nested.commandMatchesKnownCheck,
        commandDigest: start?.commandDigest ?? nested.commandDigest,
        commandTruncated: start?.commandTruncated ?? nested.commandTruncated,
        requiredDigests: ctx.requiredDigests,
      };
      const run: EvidenceVerificationRun = {
        callId: nested.nestedCallId,
        toolName: nested.toolName,
        command,
        entryId: ctx.entryId,
        startEntryId: start?.entryId ?? null,
        timestamp: nestedTs,
        exitStatus: nested.isError
          ? 'failed'
          : passed
            ? 'passed'
            : pd?.status === 'running'
              ? 'running'
              : 'failed',
        exitCode,
        kind: ctx.classifyCommandKind(
          command,
          ctx.ownerMessage,
          ctx.filesEdited.length > 0,
          ctx.required,
          preTruncation,
        ),
      };
      ctx.verifications.push(run);
      if (start?.order) {
        ctx.verificationOrders.set(run, start.order);
      }
      ctx.verificationCommandKeys.set(
        run,
        preTruncation.commandDigest ?? commandDigestOf(command),
      );
      if (start) ctx.attempts.set(start.callId, run);
      continue;
    }

    if (ctx.sourceReadTools.has(nested.toolName as EvidenceSourceRead['toolName'])) {
      const readTool = nested.toolName as EvidenceSourceRead['toolName'];
      ctx.sourcesRead.push({
        toolName: readTool,
        target: ctx.extractSourceTarget(readTool, nested.arguments),
        callId: nested.nestedCallId,
        entryId: ctx.entryId,
        timestamp: nestedTs,
        ok: !nested.isError && !(readTool === 'memory_recall' && nested.memoryError),
      });
    }
  }

  // H4 + H5: Respect authoritative `nestedEvidenceMeta` when limits were exceeded or recovery was incomplete.
  if (meta) {
    if (meta.hasEdit && (!observedEditInThisScript || meta.omittedEditCount > 0)) {
      if (!observedEditInThisScript) {
        ctx.filesEdited.push({
          path: '(omitted nested edits)',
          displayPath: '(omitted nested edits)',
          toolName: 'apply_patch',
          callId: ctx.callId,
          entryId: ctx.entryId,
          timestamp: ctx.fallbackTimestamp,
          viaSubagent: false,
        });
      }
      ctx.editOrders.push({
        entryId: ctx.entryId,
        parentKey: fallbackParentKey,
        ...(meta.maxEditEndSeq !== undefined ? { endSeq: meta.maxEditEndSeq } : { orderAmbiguous: true }),
      });
    }
    if (meta.hasIncompleteEvidence) {
      ctx.markUnknownEffects();
      // Conservatively mark any verification within or preceding this codemode run as stale when
      // evidence is incomplete (e.g. cancelled mutating call, recovery read failure, truncated edits/checks).
      ctx.editOrders.push({
        entryId: ctx.entryId,
        parentKey: fallbackParentKey,
        orderAmbiguous: true,
      });
    }
  } else if (ctx.isError && nestedList.length === 0) {
    // H5: Distinguish missing evidence on an abrupt error result (where neither nestedEvidence nor
    // nestedEvidenceMeta was attached) from zero effects.
    const rawCalls = Array.isArray(ctx.details?.calls) ? ctx.details.calls : undefined;
    if (!rawCalls || rawCalls.length > 0) {
      ctx.markUnknownEffects();
      ctx.editOrders.push({
        entryId: ctx.entryId,
        parentKey: fallbackParentKey,
        orderAmbiguous: true,
      });
    }
  }
}

export { commandDigestOf };
