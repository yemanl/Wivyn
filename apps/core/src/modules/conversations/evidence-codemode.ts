import type { EntryId } from '@earendil-works/pi-durable';
import { parseCodemodeNestedEvidence } from '../../runtime/codemode-evidence.js';
import type { TurnChangeRecord } from '../changes/index.js';
import type {
  EvidenceFileEdit,
  EvidenceSourceRead,
  EvidenceVerificationRun,
} from './evidence.js';

export type NestedToolCallMeta = {
  readonly callId: string;
  readonly name: string;
  readonly arguments: Record<string, unknown>;
  readonly entryId: EntryId;
  readonly timestamp: number;
};

export type EditOrderEntry = {
  readonly entryId: number;
  readonly parentCallId?: string;
  readonly endSeq?: number;
};

export type VerificationOrderEntry = {
  readonly parentCallId?: string;
  readonly startSeq?: number;
};

export type CodemodeEvidenceIngestContext = {
  readonly entryId: number;
  readonly callId: string;
  readonly metaEntryId: number | null;
  readonly fallbackTimestamp: number;
  readonly details: Record<string, unknown> | undefined;
  readonly ownerMessage: string;
  readonly required: string[];
  readonly turnChanges: TurnChangeRecord | undefined;
  readonly seenNestedCallIds: Set<string>;
  readonly filesEdited: EvidenceFileEdit[];
  readonly editOrders: EditOrderEntry[];
  readonly verifications: EvidenceVerificationRun[];
  readonly verificationOrders: Map<EvidenceVerificationRun, VerificationOrderEntry>;
  readonly attempts: Map<string, EvidenceVerificationRun>;
  readonly processes: Map<string, NestedToolCallMeta>;
  readonly nestedProcessStarts: Map<string, { readonly parentCallId: string; readonly startSeq: number }>;
  readonly sourcesRead: EvidenceSourceRead[];
  readonly shellStates: Map<string, string>;
  readonly resolutions: Map<string, number>;
  readonly sourceReadTools: ReadonlySet<EvidenceSourceRead['toolName']>;
  readonly matchTrackedFile: (rawPath: string) => { path: string; displayPath: string };
  readonly parseExitCodeFromText: (text: string) => number | null;
  readonly classifyCommandKind: (
    command: string,
    ownerMessage: string,
    hasFileEditsSoFar: boolean,
    required: string[],
  ) => 'verification' | 'probe' | 'command';
  readonly extractSourceTarget: (
    toolName: EvidenceSourceRead['toolName'],
    args: Record<string, unknown>,
  ) => string;
  readonly stringArray: (value: unknown) => string[];
};

/**
 * Ingests `details.nestedEvidence` from a settled `codemode` `pi.tool-result` entry in
 * deterministic execution order, deduplicated by `nestedCallId` so restart/replay counts each
 * nested edit and verification strictly once.
 */
export function ingestCodemodeNestedEvidence(ctx: CodemodeEvidenceIngestContext): void {
  const nestedList = parseCodemodeNestedEvidence(ctx.details?.nestedEvidence);
  for (let idx = 0; idx < nestedList.length; idx++) {
    const nested = nestedList[idx]!;
    if (ctx.seenNestedCallIds.has(nested.nestedCallId)) continue;
    ctx.seenNestedCallIds.add(nested.nestedCallId);
    const startSeq = nested.startSeq ?? (idx + 1) * 2 - 1;
    const endSeq = nested.endSeq ?? (idx + 1) * 2;
    const nestedTs = nested.timestamp || ctx.fallbackTimestamp;

    if ((nested.toolName === 'write' || nested.toolName === 'edit') && !nested.isError) {
      const rawPath =
        nested.arguments.path ?? nested.arguments.file_path ?? nested.arguments.filePath ?? '';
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
      ctx.editOrders.push({ entryId: ctx.entryId, parentCallId: ctx.callId, endSeq });
      ctx.shellStates.delete(matched.path);
      ctx.resolutions.set(matched.path, ctx.metaEntryId ?? 0);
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
      ctx.verificationOrders.set(run, { parentCallId: ctx.callId, startSeq });
      ctx.attempts.set(nested.nestedCallId, run);
      const failureObs = ctx.turnChanges?.shellFailures?.find(
        item => item.callId === nested.nestedCallId,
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
        ctx.filesEdited.push({
          ...ctx.matchTrackedFile(path),
          toolName: 'bash',
          callId: nested.nestedCallId,
          entryId: ctx.entryId,
          timestamp: nestedTs,
          viaSubagent: false,
        });
        ctx.editOrders.push({ entryId: ctx.entryId, parentCallId: ctx.callId, endSeq });
      }
      continue;
    }

    if (nested.toolName === 'process_start' || nested.toolName === 'process_output') {
      const procId =
        nested.toolName === 'process_start' ? nested.processDetails?.id : nested.arguments.id;
      if (nested.toolName === 'process_start' && !nested.isError && typeof procId === 'string') {
        ctx.processes.set(procId, {
          callId: nested.nestedCallId,
          name: 'process_start',
          arguments: nested.arguments,
          entryId: (ctx.metaEntryId ?? ctx.entryId) as EntryId,
          timestamp: nestedTs,
        });
        ctx.nestedProcessStarts.set(procId, { parentCallId: ctx.callId, startSeq });
      }
      const start =
        nested.toolName === 'process_start'
          ? {
              callId: nested.nestedCallId,
              arguments: nested.arguments,
              entryId: ctx.metaEntryId ?? ctx.entryId,
            }
          : typeof procId === 'string'
            ? ctx.processes.get(procId)
            : undefined;
      const command = typeof start?.arguments.command === 'string' ? start.arguments.command.trim() : '';
      const exitCode = nested.exitCode;
      const pd = nested.processDetails;
      const passed =
        pd?.status === 'exited' &&
        exitCode === 0 &&
        !pd.signal &&
        Boolean(start) &&
        (nested.toolName === 'process_start' || (procId === pd.id && pd.command === command));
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
        ),
      };
      ctx.verifications.push(run);
      const startOrderInfo =
        nested.toolName === 'process_start'
          ? { parentCallId: ctx.callId, startSeq }
          : typeof procId === 'string'
            ? ctx.nestedProcessStarts.get(procId)
            : undefined;
      if (startOrderInfo) {
        ctx.verificationOrders.set(run, startOrderInfo);
      }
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
}
