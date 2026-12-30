import { LiveDoc, type Conversation, type EntryId, type EntryRecord, type LiveState, type TaskId } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT as context, type ModuleContext } from '../../runtime/module.js';
import { entriesOf, placedSubmissionsOf, readConversationRequests } from './projections.js';
import { classifyEntries, type Ledger } from './registry.js';
import type { Request } from './transcript.js';
import type { ActiveRunInputs, ActiveRunPlacedInput, InternalReportMeta, LegacyReportLookup } from './types.js';

export type ActiveTurnOrigin = 'owner' | 'pulse' | 'backgroundTask' | 'routine' | 'internalFeedback';

export type ActiveTurnRoutineInfo = {
  automationId: string;
  runId: string;
  name: string;
};

export type ActiveTurnReportInfo = {
  taskId: string;
  status: 'finished' | 'failed';
  contributors?: readonly { readonly taskId: string; readonly status: 'finished' | 'failed' }[] | undefined;
};

export type ActiveTurnAttribution = {
  rootRequestId: string | undefined;
  origin: ActiveTurnOrigin | undefined;
  routine?: ActiveTurnRoutineInfo | undefined;
  report?: ActiveTurnReportInfo | undefined;
};

async function collectTaskAncestors(
  ctx: ModuleContext,
  taskId: number,
): Promise<{
  ancestors: Set<number>;
  conversationId: Conversation['id'] | undefined;
  found: boolean;
}> {
  const ancestors = new Set<number>([taskId]);
  const harness = ctx.harness();
  let currentId: number | undefined = taskId;
  let conversationId: Conversation['id'] | undefined;
  let found = false;
  for (let depth = 0; depth < 16 && currentId !== undefined; depth++) {
    const record = await harness.getTask(currentId as TaskId, context);
    if (!record) break;
    if (depth === 0) {
      found = true;
      conversationId = record.conversationId;
    }
    const owner = record.owner as number | undefined;
    if (owner === undefined || ancestors.has(owner)) break;
    ancestors.add(owner);
    currentId = owner;
  }
  return { ancestors, conversationId, found };
}

export function latestPlaced<T extends { entry: number }>(placed: readonly T[]): T | undefined {
  return placed.reduce<T | undefined>((latest, row) =>
    !latest || row.entry > latest.entry ? row : latest, undefined);
}

export async function resolveActiveTurnAttribution(input: {
  ctx: ModuleContext;
  rootOrigin: 'owner' | 'pulse' | undefined;
  rootConv: Conversation | undefined;
  rootRequests: readonly Request[];
  allEntries?: readonly EntryRecord[];
  ledgerRequests: Ledger['requests'];
  live: LiveState | undefined;
  isChild: boolean;
  taskId: number | undefined;
}): Promise<ActiveTurnAttribution> {
  const { ctx, rootOrigin, rootConv, rootRequests, ledgerRequests, live, isChild, taskId } = input;
  if (!rootConv) {
    return { rootRequestId: undefined, origin: undefined };
  }

  const allEntries = input.allEntries ?? await entriesOf(rootConv);
  const placedSubmissions = await placedSubmissionsOf(ctx, rootConv, allEntries);
  const classification = classifyEntries(allEntries, {
    requests: rootRequests,
    live,
    placedSubmissions,
    isChild: false,
  });

  // When executing a tool on the root conversation, verify that taskId belongs to this conversation and active run.
  let taskAncestors: Set<number> | undefined;
  let isReviewTask = false;
  let matchesFeedbackEntry = false;
  if (taskId !== undefined && !isChild) {
    const chain = await collectTaskAncestors(ctx, taskId);
    taskAncestors = chain.ancestors;
    if (chain.found && chain.conversationId !== rootConv.id) {
      return { rootRequestId: undefined, origin: undefined };
    }
    isReviewTask =
      classification.feedbackRecords.some(fb => fb.data.reviewTaskId === taskId) ||
      Boolean(live?.run?.yield?.tasks?.includes(taskId as TaskId));
    matchesFeedbackEntry = allEntries.some(
      entry =>
        classification.internalFeedbackEntryIds.has(entry.id) &&
        entry.byTaskId !== undefined &&
        chain.ancestors.has(entry.byTaskId as number),
    );
    const matchesLiveRun = Boolean(
      live?.run &&
        (chain.ancestors.has(live.run.taskId as number) ||
          live.tools?.some(slot => slot.taskId === (taskId as TaskId)) ||
          live.nestedTools?.some(slot => slot.taskId === (taskId as TaskId))),
    );
    if (!isReviewTask && !matchesFeedbackEntry && !matchesLiveRun) {
      return { rootRequestId: undefined, origin: undefined };
    }
  }

  // Resolve placed requests belonging to the active run rather than blindly taking the latest pending request.
  let runPlaced: Array<Request & { entry: EntryId }> = [];
  let matchedAllRunInputs = false;
  let matchedByRunFirst = false;
  const runInputIds = live?.run?.inputs?.length ? new Set(live.run.inputs) : undefined;
  if (runInputIds) {
    const candidates = rootRequests.filter(
      (item): item is Request & { entry: EntryId } => item.entry !== undefined,
    );
    if (candidates.length) {
      const { out, matchedIds } = await rootConv.commit(
        async tx => {
          const out: Array<Request & { entry: EntryId }> = [];
          const matchedIds = new Set<number>();
          for (const req of candidates) {
            const sub = await tx.submissionByRequest(rootConv.id, req.requestId);
            if (sub?.type === 'input' && runInputIds.has(sub.id)) {
              out.push(req);
              matchedIds.add(sub.id as number);
            }
          }
          return { out, matchedIds };
        },
        context,
      );
      runPlaced = out.sort((a, b) => a.entry - b.entry);
      matchedAllRunInputs = out.length > 0 && matchedIds.size === runInputIds.size;
    }
  } else if (live?.run?.first !== undefined) {
    const byFirst = rootRequests
      .filter(
        (item): item is Request & { entry: EntryId } =>
          item.status === 'pending' && item.entry !== undefined && item.entry >= live.run!.first!,
      )
      .sort((a, b) => a.entry - b.entry);
    // Require the run's first entry itself to match an admitted request so an unresolved input cannot fall back to an unrelated pending request.
    if (byFirst.some(item => item.entry === live.run!.first)) {
      runPlaced = byFirst;
      matchedByRunFirst = true;
    }
  } else if (!live?.run && (taskId === undefined || isChild)) {
    runPlaced = rootRequests
      .filter((item): item is Request & { entry: EntryId } => item.status === 'pending' && item.entry !== undefined)
      .sort((a, b) => a.entry - b.entry);
  }

  const activePlaced = latestPlaced(runPlaced);
  if (!activePlaced) {
    if (isChild) {
      const pendingId = rootRequests.find(item => item.status === 'pending')?.requestId;
      return { rootRequestId: pendingId, origin: undefined };
    }
    if (rootOrigin === 'pulse') {
      const pendingId = rootRequests.find(item => item.status === 'pending')?.requestId;
      return { rootRequestId: pendingId, origin: pendingId ? 'pulse' : undefined };
    }
    return { rootRequestId: undefined, origin: undefined };
  }

  if (isChild) {
    return { rootRequestId: activePlaced.requestId, origin: undefined };
  }

  const activeEntry = allEntries.find(entry => entry.id === activePlaced.entry);
  const ledgerRow = ledgerRequests.find(row => row.requestId === activePlaced.requestId);

  const isInternalFeedback =
    isReviewTask ||
    matchesFeedbackEntry ||
    (taskAncestors !== undefined &&
      allEntries.some(
        entry =>
          classification.internalFeedbackEntryIds.has(entry.id) &&
          entry.byTaskId !== undefined &&
          taskAncestors!.has(entry.byTaskId as number),
      )) ||
    [...classification.internalFeedbackEntryIds].some(entryId => entryId > activePlaced.entry) ||
    classification.feedbackRecords.some(
      fb =>
        fb.data.decision === 'continue' &&
        fb.data.candidateAnswerEntryId > activePlaced.entry &&
        fb.data.runRequestIds.includes(activePlaced.requestId),
    );

  if (rootOrigin === 'pulse') {
    return { rootRequestId: activePlaced.requestId, origin: 'pulse' };
  }

  if (!activeEntry) {
    return { rootRequestId: activePlaced.requestId, origin: undefined };
  }

  const classifiedKind = classification.inputKindByEntry.get(activePlaced.entry);

  const feedback = isInternalFeedback || classifiedKind === 'internalFeedback';
  if (
    classifiedKind === 'routine' ||
    activePlaced.provenance?.kind === 'routine' ||
    ledgerRow?.origin === 'routine' ||
    ledgerRow?.routine !== undefined
  ) {
    const routine: ActiveTurnRoutineInfo | undefined = ledgerRow?.routine
      ? {
          automationId: ledgerRow.routine.automationId,
          runId: ledgerRow.routine.runId,
          name: ledgerRow.routine.name,
        }
      : activePlaced.provenance?.kind === 'routine'
        ? {
            automationId: activePlaced.provenance.automationId,
            runId: activePlaced.provenance.runId,
            name: activePlaced.provenance.name,
          }
        : undefined;
    return {
      rootRequestId: activePlaced.requestId,
      origin: feedback ? 'internalFeedback' : 'routine',
      ...(routine ? { routine } : {}),
    };
  }
  if (
    classifiedKind === 'backgroundTask' ||
    activePlaced.provenance?.kind === 'backgroundTask' ||
    activePlaced.source?.kind === 'backgroundTask' ||
    ledgerRow?.origin === 'backgroundTask' ||
    ledgerRow?.report !== undefined
  ) {
    const report: ActiveTurnReportInfo | undefined = ledgerRow?.report
      ? {
          taskId: ledgerRow.report.taskId,
          status: ledgerRow.report.status,
          ...(ledgerRow.report.contributors?.length
            ? { contributors: ledgerRow.report.contributors }
            : {}),
        }
      : activePlaced.provenance?.kind === 'backgroundTask'
        ? { taskId: activePlaced.provenance.taskId, status: activePlaced.provenance.status }
        : activePlaced.source?.kind === 'backgroundTask'
          ? { taskId: activePlaced.source.taskId, status: activePlaced.source.status }
          : undefined;
    return {
      rootRequestId: activePlaced.requestId,
      origin: feedback ? 'internalFeedback' : 'backgroundTask',
      ...(report ? { report } : {}),
    };
  }
  if (
    classifiedKind === 'pulse' ||
    activePlaced.provenance?.kind === 'pulse' ||
    ledgerRow?.origin === 'pulse'
  ) {
    return { rootRequestId: activePlaced.requestId, origin: 'pulse' };
  }

  if (feedback) return { rootRequestId: activePlaced.requestId, origin: 'internalFeedback' };

  // Positive verification required for owner provenance (never default on missing/unverified attribution).
  // If any request in the executing run carries non-owner provenance, never promote the run to owner.
  const hasNonOwnerInRun = runPlaced.some(req => {
    const kind = classification.inputKindByEntry.get(req.entry);
    const row = ledgerRequests.find(r => r.requestId === req.requestId);
    return (
      kind !== 'owner' ||
      req.provenance !== undefined ||
      req.source !== undefined ||
      row === undefined ||
      row.origin !== undefined ||
      row.report !== undefined ||
      row.routine !== undefined
    );
  });
  const entryTaskMatchesRun =
    activeEntry.byTaskId === undefined ||
    live?.run?.taskId === undefined ||
    activeEntry.byTaskId === live.run.taskId ||
    Boolean(taskAncestors?.has(activeEntry.byTaskId as number));
  const hasVerifiedPlacedSubmission = runInputIds
    ? matchedAllRunInputs
    : matchedByRunFirst
      ? entryTaskMatchesRun && (Boolean(placedSubmissions?.inputs.has(activePlaced.entry)) || Boolean(ledgerRow?.inherited))
      : Boolean(placedSubmissions?.inputs.has(activePlaced.entry)) || Boolean(ledgerRow?.inherited);
  if (
    !hasNonOwnerInRun &&
    activeEntry.kind === 'pi.user' &&
    classifiedKind === 'owner' &&
    ledgerRow !== undefined &&
    ledgerRow.origin === undefined &&
    ledgerRow.report === undefined &&
    ledgerRow.routine === undefined &&
    activePlaced.source === undefined &&
    activePlaced.provenance === undefined &&
    hasVerifiedPlacedSubmission
  ) {
    return { rootRequestId: activePlaced.requestId, origin: 'owner' };
  }

  return { rootRequestId: activePlaced.requestId, origin: undefined };
}

/**
 * Resolves the executing run's placed inputs and committed entry IDs in one bounded operation using
 * `LiveDoc`, submission records, and the admissions ledger without scanning historical entries.
 */
export async function resolveActiveRunInputs(input: {
  readonly ctx: ModuleContext;
  readonly conv: Conversation;
  readonly conversationId: string;
  readonly rootOrigin: 'owner' | 'pulse';
  readonly stored: Ledger;
  readonly resolveLegacyReport: (lookup: LegacyReportLookup) => InternalReportMeta | undefined;
}): Promise<ActiveRunInputs> {
  const { ctx, conv, conversationId, rootOrigin, stored, resolveLegacyReport } = input;
  const live = (await ctx.harness().snapshot(LiveDoc, conv.id, context)) as LiveState | undefined;

  const rowByRequestId = new Map<string, (typeof stored.requests)[number]>(
    stored.requests.map(row => [row.requestId, row]),
  );
  const originOfRow = (row: (typeof stored.requests)[number]): ActiveRunPlacedInput['origin'] => {
    if (rootOrigin === 'pulse' || row.origin === 'pulse') return 'pulse';
    if (row.routine !== undefined || row.origin === 'routine') return 'routine';
    if (row.report !== undefined) return 'backgroundTask';
    if (
      row.origin === undefined &&
      resolveLegacyReport({
        conversationId: stored.conversationId,
        requestId: row.requestId,
        message: row.message,
        images: row.images,
        files: row.files,
        mode: row.mode,
        inherited: Boolean(row.inherited),
      }) !== undefined
    ) {
      return 'backgroundTask';
    }
    return 'owner';
  };

  const placedInputs: ActiveRunPlacedInput[] = [];
  const seenRequestIds = new Set<string>();
  const pushRow = (row: (typeof stored.requests)[number], entryId: number) => {
    if (seenRequestIds.has(row.requestId)) return;
    seenRequestIds.add(row.requestId);
    placedInputs.push({
      requestId: row.requestId,
      entryId,
      message: row.message,
      origin: originOfRow(row),
      ...(row.mode ? { mode: row.mode } : {}),
    });
  };

  await conv.commit(async tx => {
    const runInputs = live?.run?.inputs;
    if (runInputs?.length) {
      for (const subId of runInputs) {
        const sub = await tx.submission(subId);
        if (sub?.type !== 'input' || sub.entry === undefined || !sub.requestId) continue;
        const row = rowByRequestId.get(sub.requestId);
        if (!row) continue;
        pushRow(row, Number(sub.entry));
      }
      return;
    }

    if (live?.run?.first !== undefined) {
      const firstId = Number(live.run.first);
      const candidates: ActiveRunPlacedInput[] = [];
      let matchedFirst = false;
      for (let i = stored.requests.length - 1; i >= 0; i--) {
        const row = stored.requests[i]!;
        if (row.inherited) break;
        const sub = await tx.submissionByRequest(conv.id, row.requestId);
        if (!sub || sub.type !== 'input') continue;
        if (sub.status === 'placed' && sub.entry !== undefined) {
          const entryId = Number(sub.entry);
          if (entryId >= firstId) {
            candidates.push({
              requestId: row.requestId,
              entryId,
              message: row.message,
              origin: originOfRow(row),
              ...(row.mode ? { mode: row.mode } : {}),
            });
            if (entryId === firstId) matchedFirst = true;
          }
        } else if (
          (sub.status === 'done' || sub.status === 'unanswered') &&
          sub.entry !== undefined &&
          Number(sub.entry) < firstId
        ) {
          break;
        }
      }
      if (matchedFirst) {
        for (const item of candidates) {
          if (!seenRequestIds.has(item.requestId)) {
            seenRequestIds.add(item.requestId);
            placedInputs.push(item);
          }
        }
      }
      return;
    }

    // No active run in LiveDoc: inspect only trailing un-settled non-inherited requests (at most 1 lookup when idle).
    for (let i = stored.requests.length - 1; i >= 0; i--) {
      const row = stored.requests[i]!;
      if (row.inherited) break;
      const sub = await tx.submissionByRequest(conv.id, row.requestId);
      if (!sub || sub.type !== 'input') continue;
      if (sub.status === 'done' || sub.status === 'unanswered') break;
      if (sub.status === 'placed' && sub.entry !== undefined) {
        pushRow(row, Number(sub.entry));
      }
    }
  }, context);

  placedInputs.sort((a, b) => a.entryId - b.entryId);
  const originalInput = placedInputs[0];
  const latestInput = placedInputs.at(-1);
  return {
    rootConversationId: conversationId,
    rootOrigin,
    placedInputs,
    ...(originalInput ? { originalInput } : {}),
    ...(latestInput ? { latestInput } : {}),
  };
}

export type ActiveTurnResult = {
  rootConversationId: string;
  childConversationId?: string;
  rootRequestId?: string;
  origin?: ActiveTurnOrigin;
  routine?: ActiveTurnRoutineInfo;
  report?: ActiveTurnReportInfo;
};

export async function resolveActiveTurnSummary(input: {
  readonly ctx: ModuleContext;
  readonly rootEntry: { readonly conversationId: string; readonly nativeId: number; readonly origin?: 'owner' | 'pulse' | undefined };
  readonly selfEntry: { readonly conversationId: string; readonly parent?: string | undefined };
  readonly rootConv: Conversation | undefined;
  readonly storedRoot: Ledger | undefined;
  readonly resolveLegacyReport: (lookup: LegacyReportLookup) => InternalReportMeta | undefined;
  readonly taskId?: number | undefined;
}): Promise<ActiveTurnResult> {
  const { ctx, rootEntry, selfEntry, rootConv, storedRoot, resolveLegacyReport, taskId } = input;
  const allEntries = rootConv ? await entriesOf(rootConv) : [];
  const rootRequests =
    rootConv && storedRoot
      ? await readConversationRequests(rootConv, storedRoot, resolveLegacyReport, {
          harness: ctx.harness(),
          entries: allEntries,
        })
      : [];
  const live = rootConv
    ? ((await ctx.harness().snapshot(LiveDoc, rootConv.id, context)) as LiveState | undefined)
    : undefined;
  const attribution = await resolveActiveTurnAttribution({
    ctx,
    rootOrigin: rootEntry.origin,
    rootConv,
    rootRequests,
    allEntries,
    ledgerRequests: storedRoot?.requests ?? [],
    live,
    isChild: Boolean(selfEntry.parent),
    taskId,
  });

  return {
    rootConversationId: rootEntry.conversationId,
    ...(selfEntry.parent ? { childConversationId: selfEntry.conversationId } : {}),
    ...(attribution.rootRequestId ? { rootRequestId: attribution.rootRequestId } : {}),
    ...(attribution.origin ? { origin: attribution.origin } : {}),
    ...(attribution.routine ? { routine: attribution.routine } : {}),
    ...(attribution.report ? { report: attribution.report } : {}),
  };
}

export function formatActiveTurnProvenance(
  active:
    | {
        rootConversationId: string;
        childConversationId?: string;
        rootRequestId?: string;
        origin?: ActiveTurnOrigin;
        routine?: ActiveTurnRoutineInfo;
        report?: ActiveTurnReportInfo;
      }
    | undefined,
) {
  if (!active) return undefined;
  if (active.childConversationId) {
    return {
      provenance: 'delegation' as const,
      rootConversationId: active.rootConversationId,
      childConversationId: active.childConversationId,
      ...(active.rootRequestId ? { rootRequestId: active.rootRequestId } : {}),
    };
  }
  if (!active.rootRequestId || !active.origin) return undefined;
  return {
    provenance: active.origin,
    rootConversationId: active.rootConversationId,
    rootRequestId: active.rootRequestId,
    ...(active.routine ? { routine: active.routine } : {}),
    ...(active.report ? { report: active.report } : {}),
  };
}
