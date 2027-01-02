import {
  type Conversation,
  type ConversationId,
  defineTask,
  type EntryId,
  type EntryRecord,
  GenerationTask,
  type HookApi,
  hook,
  hookTask,
  LiveDoc,
  type LiveState,
  type RunEnd,
  type RunEndApi,
  type TaskId,
  type Tx,
  type YieldDecision,
} from '@earendil-works/pi-durable';
import { ASK_TOOL } from '@wivyn/protocol';
import { BACKGROUND_CONTEXT as context, type ModuleContext } from '../../runtime/module.js';
import { assistantTruncation } from '../../runtime/completion-errors.js';
import type { TurnChangeRecord } from '../changes/index.js';
import {
  blockingGaps,
  buildGapContinuationPrompt,
  extractAssistantMessageText,
  extractTurnCompletionEvidence,
  MAX_COMPLETION_CONTINUATIONS,
  type SubagentFileChangeEvidence,
  type TurnCompletionEvidence,
  TurnEvidenceDoc,
  upsertSettlementOverride,
  upsertTurnEvidence,
} from './evidence.js';
import { latestPlaced } from './provenance.js';
import { entriesRange, requestEntries } from './projections.js';
import {
  Admissions,
  FeedbackEntry,
  type Ledger,
  type Entry,
  normalizeFeedbackEntryData,
} from './registry.js';
import type { Request } from './transcript.js';

const COMPLETION_GATE_PRODUCER = 'wivyn.completion-gate';

type CompletionCheckInput = {
  requestId: string;
  ownerMessage: string;
  candidateAnswerText: string;
  firstEntryId: number;
};

type CompletionCheckState = {
  phase: 'start';
};

type GateDeps = {
  readonly ctx: ModuleContext;
  readonly registry: () => Promise<{ conversations: Entry[] }>;
  readonly ledger: (conversation: Conversation) => Promise<Ledger>;
  readonly requests: (conversation: Conversation) => Promise<Request[]>;
};

async function readEntriesFromHook(
  api: Pick<HookApi | RunEndApi, 'entries'>,
  minEntryId: EntryId,
  maxEntryId?: EntryId,
): Promise<EntryRecord[]> {
  if (maxEntryId !== undefined && maxEntryId < minEntryId) return [];
  const entries: EntryRecord[] = [];
  let cursor: Parameters<typeof api.entries>[2];
  do {
    const page = await api.entries(
      {
        order: 'ascending',
        minEntryId,
        ...(maxEntryId !== undefined ? { maxEntryId } : {}),
      },
      500,
      cursor,
      context,
    );
    entries.push(...page.items);
    cursor = page.next;
  } while (cursor);
  return entries;
}

async function readAskAnswers(
  ctx: ModuleContext,
  nativeId: ConversationId,
  entries: readonly EntryRecord[],
): Promise<Map<string, string | null> | undefined> {
  if (!ctx.has('ask')) return undefined;
  const callIds: string[] = [];
  for (const entry of entries) {
    if (entry.kind !== 'pi.assistant' || !entry.model) continue;
    for (const msg of entry.model) {
      if (msg.role !== 'assistant' || !Array.isArray(msg.content)) continue;
      for (const block of msg.content as unknown as readonly Record<string, unknown>[]) {
        if (block.type === 'toolCall' && block.name === ASK_TOOL && typeof block.id === 'string') {
          callIds.push(block.id);
        }
      }
    }
  }
  if (callIds.length === 0) return undefined;
  const ask = ctx.use('ask');
  const map = new Map<string, string | null>();
  await Promise.all(
    callIds.map(async callId => {
      const answer = await ask.answerOf(nativeId, callId).catch(() => null);
      map.set(callId, answer);
    }),
  );
  return map;
}

async function readTurnChanges(
  ctx: ModuleContext,
  conversationId: string,
  requestId: string,
): Promise<TurnChangeRecord | undefined> {
  if (!ctx.has('changes')) return undefined;
  const turns = await ctx.use('changes').turns(conversationId);
  return turns.find(turn => turn.requestId === requestId);
}

function readSubagentFileChanges(
  ctx: ModuleContext,
  conversationId: string,
  requestId: string,
  projectCwd: string | null | undefined,
): readonly SubagentFileChangeEvidence[] | undefined {
  if (!ctx.has('task')) return undefined;
  const tasks = ctx.use('task');
  const changes = tasks.listSharedFileChangesByRequest(conversationId, requestId);
  const shared = new Map<string, boolean>();
  return changes.filter(change => {
    if (!shared.has(change.agentId)) {
      const cwd = tasks.getTask(conversationId, change.agentId)?.workingDir;
      shared.set(change.agentId, !cwd || projectCwd === undefined || cwd === projectCwd);
    }
    return shared.get(change.agentId);
  });
}

async function readRunAttribution(
  tx: Tx,
  nativeId: ConversationId,
  ownerTaskId: TaskId | undefined,
  fallbackRequestId: string,
) {
  const live = await tx.doc(LiveDoc, nativeId);
  const admissions = await tx.doc(Admissions, nativeId);
  const candidateAnswerEntryId = live.run?.yield?.answer as number | undefined;
  const generationTaskId = (ownerTaskId as number | undefined) ?? (live.run?.taskId as number | undefined);
  const runRequestIds: string[] = [];
  for (const subId of live.run?.inputs ?? []) {
    const sub = await tx.submission(subId);
    if (sub?.requestId) runRequestIds.push(sub.requestId);
  }
  if (runRequestIds.length === 0) runRequestIds.push(fallbackRequestId);
  return {
    conversationId: admissions.conversationId,
    candidateAnswerEntryId,
    generationTaskId,
    runRequestIds,
    delegationRequestId: runRequestIds.at(-1) ?? fallbackRequestId,
  };
}

export function createCompletionGate(deps: GateDeps) {
  const { ctx, registry, ledger, requests } = deps;

  const CompletionCheckTask = defineTask<CompletionCheckInput, CompletionCheckState, YieldDecision>({
    name: 'wivyn.completion.check',
    version: 1,
    initial: () => ({ phase: 'start' }),
    phases: {
      start: async (task, runtime, taskContext) => {
        const conversation = await ctx.harness().conversation(task.conversationId, taskContext);
        const admissionsSnap = await ctx.harness().snapshot(Admissions, task.conversationId, taskContext);
        const publicConvId = admissionsSnap?.conversationId ?? '';
        const [entries, turnChanges, liveSnap] = await Promise.all([
          conversation ? entriesRange(conversation, task.input.firstEntryId as EntryId) : Promise.resolve([]),
          publicConvId ? readTurnChanges(ctx, publicConvId, task.input.requestId) : Promise.resolve(undefined),
          ctx.harness().snapshot(LiveDoc, task.conversationId, taskContext),
        ]);
        const askAnswers = await readAskAnswers(ctx, task.conversationId, entries);
        const subagentFileChanges = publicConvId
          ? readSubagentFileChanges(ctx, publicConvId, task.input.requestId, admissionsSnap?.requests.find(row => row.requestId === task.input.requestId)?.snapshot?.projectCwd)
          : undefined;

        await runtime.commit(async tx => {
          const attribution = await readRunAttribution(
            tx,
            task.conversationId,
            task.owner,
            task.input.requestId,
          );
          const evidenceDoc = await tx.doc(TurnEvidenceDoc, task.conversationId);
          const previous = evidenceDoc.turns.find(turn => turn.requestId === task.input.requestId);
          const { evidence, fingerprint } = extractTurnCompletionEvidence({
            requestId: task.input.requestId,
            ownerMessage: task.input.ownerMessage,
            entries,
            candidateAnswerText: task.input.candidateAnswerText,
            lastAnswerEntryId: attribution.candidateAnswerEntryId ?? null,
            turnChanges,
            subagentFileChanges,
            live: liveSnap as LiveState | undefined,
            askAnswers,
            previous,
            now: runtime.now(),
          });

          const blockers = blockingGaps(evidence);
          const primaryGap = blockers[0];
          if (!primaryGap) {
            upsertTurnEvidence(evidenceDoc, evidence);
            if (
              attribution.candidateAnswerEntryId !== undefined &&
              attribution.generationTaskId !== undefined
            ) {
              await tx.appendEntry(FeedbackEntry, task.conversationId, {
                data: normalizeFeedbackEntryData({
                  producer: COMPLETION_GATE_PRODUCER,
                  reviewTaskId: runtime.taskId as number,
                  generationTaskId: attribution.generationTaskId,
                  conversationId: attribution.conversationId,
                  delegationRequestId: attribution.delegationRequestId,
                  runRequestIds: [...attribution.runRequestIds],
                  candidateAnswerEntryId: attribution.candidateAnswerEntryId,
                  decision: 'accept',
                  decidedAt: runtime.now(),
                  reason: 'no_blocking_gaps',
                }),
              });
            }
            return { status: 'terminal', outcome: { status: 'completed', result: {} } };
          }

          const priorCount = Math.max(0, ...evidenceDoc.turns
            .filter(turn => attribution.runRequestIds.includes(turn.requestId))
            .map(turn => turn.continuationCount));
          const madeProgress = previous?.lastFingerprint !== fingerprint;
          if (priorCount < MAX_COMPLETION_CONTINUATIONS && madeProgress) {
            const nextEvidence: TurnCompletionEvidence = {
              ...evidence,
              continuationCount: priorCount + 1,
              lastFingerprint: fingerprint,
            };
            const continuationPrompt = buildGapContinuationPrompt(blockers);
            upsertTurnEvidence(evidenceDoc, nextEvidence);
            if (
              attribution.candidateAnswerEntryId !== undefined &&
              attribution.generationTaskId !== undefined
            ) {
              await tx.appendEntry(FeedbackEntry, task.conversationId, {
                data: normalizeFeedbackEntryData({
                  producer: COMPLETION_GATE_PRODUCER,
                  reviewTaskId: runtime.taskId as number,
                  generationTaskId: attribution.generationTaskId,
                  conversationId: attribution.conversationId,
                  delegationRequestId: attribution.delegationRequestId,
                  runRequestIds: [...attribution.runRequestIds],
                  candidateAnswerEntryId: attribution.candidateAnswerEntryId,
                  decision: 'continue',
                  decidedAt: runtime.now(),
                  reason: primaryGap,
                  summary: continuationPrompt,
                }),
              });
            }
            return {
              status: 'terminal',
              outcome: { status: 'completed', result: { continue: continuationPrompt } },
            };
          }

          const finalEvidence: TurnCompletionEvidence = {
            ...evidence,
            lastFingerprint: fingerprint,
          };
          upsertTurnEvidence(evidenceDoc, finalEvidence);
          if (attribution.candidateAnswerEntryId !== undefined) {
            if (attribution.generationTaskId !== undefined) {
              await tx.appendEntry(FeedbackEntry, task.conversationId, {
                data: normalizeFeedbackEntryData({
                  producer: COMPLETION_GATE_PRODUCER,
                  reviewTaskId: runtime.taskId as number,
                  generationTaskId: attribution.generationTaskId,
                  conversationId: attribution.conversationId,
                  delegationRequestId: attribution.delegationRequestId,
                  runRequestIds: [...attribution.runRequestIds],
                  candidateAnswerEntryId: attribution.candidateAnswerEntryId,
                  decision: 'failed',
                  decidedAt: runtime.now(),
                  reason: primaryGap,
                }),
              });
            }
            upsertSettlementOverride(evidenceDoc, {
              answerEntryId: attribution.candidateAnswerEntryId,
              requestId: task.input.requestId,
              status: 'failed',
              reason: primaryGap,
              source: 'completion_evidence',
              recordedAt: runtime.now(),
            });
          }
          return { status: 'terminal', outcome: { status: 'completed', result: {} } };
        }, taskContext);
      },
    },
    abort: async (task, runtime, taskContext) => {
      await runtime.commit(async tx => {
        const attribution = await readRunAttribution(
          tx,
          task.conversationId,
          task.owner,
          task.input.requestId,
        );
        const evidenceDoc = await tx.doc(TurnEvidenceDoc, task.conversationId);
        if (attribution.candidateAnswerEntryId !== undefined) {
          if (attribution.generationTaskId !== undefined) {
            await tx.appendEntry(FeedbackEntry, task.conversationId, {
              data: normalizeFeedbackEntryData({
                producer: COMPLETION_GATE_PRODUCER,
                reviewTaskId: runtime.taskId as number,
                generationTaskId: attribution.generationTaskId,
                conversationId: attribution.conversationId,
                delegationRequestId: attribution.delegationRequestId,
                runRequestIds: [...attribution.runRequestIds],
                candidateAnswerEntryId: attribution.candidateAnswerEntryId,
                decision: 'aborted',
                decidedAt: runtime.now(),
                reason: 'completion_check_aborted',
              }),
            });
          }
          upsertSettlementOverride(evidenceDoc, {
            answerEntryId: attribution.candidateAnswerEntryId,
            requestId: task.input.requestId,
            status: 'cancelled',
            reason: 'completion_check_aborted',
            source: 'review_feedback',
            recordedAt: runtime.now(),
          });
        }
        return {
          status: 'terminal',
          outcome: { status: 'aborted', reason: 'completion_check_aborted' },
        };
      }, taskContext);
    },
  });

  const precheck = async (
    answer: { stopReason?: string; content?: unknown },
    api: HookApi,
    hookContext: typeof context,
  ) => {
    if (
      answer.stopReason === 'length' ||
      answer.stopReason === 'aborted' ||
      answer.stopReason === 'error'
    ) {
      return undefined;
    }

    const reg = await registry();
    const convEntry = reg.conversations.find(item => item.nativeId === api.conversationId);
    if (!convEntry || convEntry.parent || convEntry.origin === 'pulse') {
      return undefined;
    }

    const [live, admissions, evidenceDoc] = await Promise.all([
      api.snapshot(LiveDoc, api.conversationId, hookContext),
      api.snapshot(Admissions, api.conversationId, hookContext),
      api.snapshot(TurnEvidenceDoc, api.conversationId, hookContext),
    ]);
    if (!live?.run || !admissions) return undefined;

    // Pi appends consumed steers in placement order. Queued inputs aren't
    // part of this run and Pi itself decides whether to take a continuation.
    const placed = [];
    for (const subId of live.run.inputs) {
      const sub = await ctx.harness().submission(subId, hookContext);
      const record = await sub?.status(hookContext);
      if (record?.type === 'input' && record.entry !== undefined) {
        placed.push({ requestId: record.requestId, entry: record.entry });
      }
    }
    const target = latestPlaced(placed);
    if (!target?.requestId) return undefined;
    const { requestId, entry } = target;

    const admittedRow = admissions.requests.find(row => row.requestId === requestId);
    if (
      !admittedRow ||
      admittedRow.origin === 'pulse' ||
      admittedRow.origin === 'routine' ||
      admittedRow.origin === 'backgroundTask' ||
      admittedRow.report ||
      admittedRow.routine
    ) {
      return undefined;
    }

    const entries = await readEntriesFromHook(api, entry);
    const [turnChanges, askAnswers] = await Promise.all([
      readTurnChanges(ctx, admissions.conversationId, requestId),
      readAskAnswers(ctx, api.conversationId, entries),
    ]);
    const subagentFileChanges = readSubagentFileChanges(ctx, admissions.conversationId, requestId, admittedRow.snapshot?.projectCwd);
    const candidateAnswerText = extractAssistantMessageText(answer.content);
    const previous = evidenceDoc?.turns.find(turn => turn.requestId === requestId);
    const { evidence } = extractTurnCompletionEvidence({
      requestId,
      ownerMessage: admittedRow.message,
      entries,
      candidateAnswerText,
      lastAnswerEntryId: null,
      turnChanges,
      subagentFileChanges,
      live,
      askAnswers,
      previous,
      now: api.now(),
    });

    if (blockingGaps(evidence).length === 0) return undefined;

    return {
      kind: 'tasks' as const,
      tasks: [
        hookTask(CompletionCheckTask, {
          requestId,
          ownerMessage: admittedRow.message,
          candidateAnswerText,
          firstEntryId: entry,
        }),
      ],
    };
  };

  // Pi reports hook exceptions and otherwise accepts the candidate. Hand a
  // failed precheck to a durable child so settlement survives a restart.
  const PrecheckFailure = defineTask<Record<string, never>, CompletionCheckState, YieldDecision>({
    name: 'wivyn.completion.precheck-failed',
    abort: async (task, runtime, taskContext) => {
      await runtime.commit(async tx => {
        const run = await readRunAttribution(tx, task.conversationId, task.owner, '');
        if (run.candidateAnswerEntryId !== undefined) {
          if (run.generationTaskId !== undefined && run.delegationRequestId) {
            await tx.appendEntry(FeedbackEntry, task.conversationId, {
              data: normalizeFeedbackEntryData({
                ...run,
                producer: COMPLETION_GATE_PRODUCER,
                reviewTaskId: runtime.taskId as number,
                generationTaskId: run.generationTaskId,
                candidateAnswerEntryId: run.candidateAnswerEntryId,
                decision: 'aborted',
                decidedAt: runtime.now(),
                reason: 'completion_precheck_aborted',
              }),
            });
          }
          const evidenceDoc = await tx.doc(TurnEvidenceDoc, task.conversationId);
          upsertSettlementOverride(evidenceDoc, {
            answerEntryId: run.candidateAnswerEntryId,
            requestId: run.delegationRequestId || null,
            status: 'cancelled',
            reason: 'completion_precheck_aborted',
            source: 'review_feedback',
            recordedAt: runtime.now(),
          });
        }
        return { status: 'terminal', outcome: { status: 'aborted', reason: 'completion_precheck_aborted' } };
      }, taskContext);
    },
    version: 1,
    initial: () => ({ phase: 'start' }),
    phases: {
      start: async (task, runtime, taskContext) => {
        await runtime.commit(async tx => {
          const run = await readRunAttribution(tx, task.conversationId, task.owner, '');
          if (!run.candidateAnswerEntryId || !run.generationTaskId || !run.delegationRequestId) {
            throw new Error('completion_precheck_attribution_missing');
          }
          await tx.appendEntry(FeedbackEntry, task.conversationId, {
            data: normalizeFeedbackEntryData({
              ...run,
              producer: COMPLETION_GATE_PRODUCER,
              reviewTaskId: runtime.taskId as number,
              generationTaskId: run.generationTaskId,
              candidateAnswerEntryId: run.candidateAnswerEntryId,
              decision: 'failed',
              decidedAt: runtime.now(),
              reason: 'completion_precheck_failed',
            }),
          });
          const evidenceDoc = await tx.doc(TurnEvidenceDoc, task.conversationId);
          upsertSettlementOverride(evidenceDoc, {
            answerEntryId: run.candidateAnswerEntryId,
            requestId: run.delegationRequestId,
            status: 'failed',
            reason: 'completion_precheck_failed',
            source: 'completion_evidence',
            recordedAt: runtime.now(),
          });
          return { status: 'terminal', outcome: { status: 'completed', result: {} } };
        }, taskContext);
      },
    },
  });

  const onYield = async (...args: Parameters<typeof precheck>) => {
    try {
      return await precheck(...args);
    } catch (error) {
      if (args[2].abortSignal?.aborted) throw error;
      return { kind: 'tasks' as const, tasks: [hookTask(PrecheckFailure, {})] };
    }
  };

  const onRunEnd = async (end: RunEnd, api: RunEndApi, hookContext: typeof context) => {
    if (end.kind !== 'answered') return;
    try {
      const conversation = await ctx.harness().conversation(api.conversationId, hookContext);
      if (!conversation) return;
      const [admissions, answerEntry] = await Promise.all([
        api.snapshot(Admissions, api.conversationId, hookContext),
        api.entry(end.answer, hookContext),
      ]);
      if (!admissions) return;

      const target = await conversation.commit(async tx => {
        const placed = [];
        for (const row of admissions.requests) {
          if (row.inherited) continue;
          const record = await tx.submissionByRequest(api.conversationId, row.requestId);
          if (record?.type === 'input' && record.status === 'done' && record.answer === end.answer) {
            placed.push({ row, entry: record.entry });
          }
        }
        return latestPlaced(placed);
      }, hookContext);

      const matched = target?.row;
      const entries = target ? await readEntriesFromHook(api, target.entry, end.last) : [];
      const [turnChanges, askAnswers] = await Promise.all([
        matched ? readTurnChanges(ctx, admissions.conversationId, matched.requestId) : Promise.resolve(undefined),
        readAskAnswers(ctx, api.conversationId, entries),
      ]);
      const subagentFileChanges = matched
        ? readSubagentFileChanges(ctx, admissions.conversationId, matched.requestId, matched.snapshot?.projectCwd)
        : undefined;

      const candidateAnswerText =
        answerEntry?.kind === 'pi.assistant' && answerEntry.model
          ? answerEntry.model
              .filter(msg => msg.role === 'assistant')
              .map(msg => extractAssistantMessageText(msg.content))
              .filter(Boolean)
              .join('\n\n')
          : '';
      const truncated = Boolean(assistantTruncation(answerEntry));

      await conversation.commit(async tx => {
        const evidenceDoc = await tx.doc(TurnEvidenceDoc, api.conversationId);
        if (end.cut !== undefined) {
          upsertSettlementOverride(evidenceDoc, {
            answerEntryId: end.answer as number,
            requestId: matched?.requestId ?? null,
            status: end.cut === 'aborted' ? 'cancelled' : 'failed',
            reason: end.cut,
            source: 'run_cut',
            recordedAt: api.now(),
          });
        }
        if (matched && !truncated) {
          const previous = evidenceDoc.turns.find(turn => turn.requestId === matched.requestId);
          const { evidence } = extractTurnCompletionEvidence({
            requestId: matched.requestId,
            ownerMessage: matched.message,
            entries,
            candidateAnswerText,
            lastAnswerEntryId: end.answer as number,
            turnChanges,
            subagentFileChanges,
            askAnswers,
            previous,
            now: api.now(),
          });
          upsertTurnEvidence(evidenceDoc, evidence);
        }
      }, hookContext);
    } catch (error) {
      console.error('Completion evidence observation failed', error instanceof Error ? error.name : 'Error');
    }
  };

  async function completionEvidence(
    conversation: Conversation,
    requestId: string,
  ): Promise<TurnCompletionEvidence | undefined> {
    const [stored, admitted, evidenceDoc, live] = await Promise.all([
      ledger(conversation),
      requests(conversation),
      ctx.harness().snapshot(TurnEvidenceDoc, conversation.id, context),
      ctx.harness().snapshot(LiveDoc, conversation.id, context),
    ]);
    const row = stored.requests.find(item => item.requestId === requestId);
    const target = admitted.find(item => item.requestId === requestId);
    if (!row || !target) return undefined;

    const subagentFileChanges = readSubagentFileChanges(ctx, stored.conversationId, requestId, row.snapshot?.projectCwd);
    const persisted = evidenceDoc?.turns.find(turn => turn.requestId === requestId);
    if (
      persisted && !subagentFileChanges?.length &&
      target.status !== 'pending' && target.answerEntryId !== undefined && persisted.lastAnswerEntryId === target.answerEntryId
    ) {
      return persisted;
    }

    if (target.entry === undefined) return undefined;
    const entries = await requestEntries(conversation, admitted, target.entry, target.answerEntryId);
    const [turnChanges, askAnswers] = await Promise.all([
      readTurnChanges(ctx, stored.conversationId, requestId),
      readAskAnswers(ctx, conversation.id, entries),
    ]);

    const answerEntry =
      target.answerEntryId !== undefined
        ? entries.find(entry => entry.id === target.answerEntryId)
        : undefined;
    const candidateAnswerText =
      answerEntry?.kind === 'pi.assistant' && answerEntry.model
        ? answerEntry.model
            .filter(msg => msg.role === 'assistant')
            .map(msg => extractAssistantMessageText(msg.content))
            .filter(Boolean)
            .join('\n\n')
        : '';

    const { evidence } = extractTurnCompletionEvidence({
      requestId,
      ownerMessage: row.message,
      entries,
      candidateAnswerText,
      lastAnswerEntryId: (target.answerEntryId as number | undefined) ?? null,
      turnChanges,
      subagentFileChanges,
      live: live as LiveState | undefined,
      askAnswers,
      previous: persisted,
      now: ctx.now(),
    });
    return evidence;
  }

  return {
    tasks: [CompletionCheckTask, PrecheckFailure],
    hooks: [
      hook(GenerationTask, {
        onYield,
        onRunEnd,
      }),
    ],
    completionEvidence,
  };
}
