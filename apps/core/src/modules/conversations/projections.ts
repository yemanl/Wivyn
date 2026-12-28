import type {
  Conversation,
  EntryId,
  EntryRecord,
  Harness,
  InboxItem,
  InboxState,
  LiveState,
  SubmissionId,
} from '@earendil-works/pi-durable';
import {
  type AgentReadiness,
  type InputProvenance,
  type MessageSource,
  type QueuedInput,
  type Snapshot,
  SnapshotSchema,
  type TranscriptPage,
  type Turn,
} from '@wivyn/protocol';
import type { EvidenceTurn } from '../../runtime/mind.js';
import { stripInner } from '../../runtime/mind-text.js';
import {
  BACKGROUND_CONTEXT as context,
  type ModuleContext,
  type PlacedSubmissions,
} from '../../runtime/module.js';
import type { storedImages } from './input.js';
import { TurnEvidenceDoc } from './evidence.js';
import {
  classifyEntries,
  type Ledger,
  nextBoundaryAfter,
  requestBoundaryEntries,
  ROUTINE_TRIGGER_ENTRY_KIND,
  routineTriggerProvenance,
  TASK_REPORT_ENTRY_KIND,
  taskReportSource,
} from './registry.js';
import {
  assistantTruncation,
  type ConversationMessage,
  messagesOf,
  projectTranscript,
  type Request,
  transcriptPage,
  type TruncationKind,
  turnStatus,
} from './transcript.js';
import {
  collectFeedbackSettlements,
  settlementCache,
  taskSettlements,
  readSettlementOverrides,
} from './settlement.js';
import type { InternalReportMeta, LegacyReportLookup, RequestResult, RequestToolResult, SettledRun } from './types.js';

export async function readConversationRequests(
  conversation: Conversation,
  stored: Ledger,
  resolveLegacyReport: (lookup: LegacyReportLookup) => InternalReportMeta | undefined,
  options?: {
    readonly harness?: Harness | undefined;
    readonly entries?: readonly EntryRecord[] | undefined;
  },
): Promise<Request[]> {
  const harness = options?.harness;
  const settlementByAnswerId = await readSettlementOverrides(harness, conversation.id);

  const rawRows = await conversation.commit(
    async tx =>
      Promise.all(
        stored.requests.map(async row => {
          const { requestId, message, images, files, inherited, report } = row;
          const effectiveReport =
            report ??
            (row.origin === undefined
              ? resolveLegacyReport({
                  conversationId: stored.conversationId,
                  requestId,
                  message,
                  images,
                  files,
                  mode: row.mode,
                  inherited: Boolean(inherited),
                })
              : undefined);
          const source: MessageSource | undefined = effectiveReport
            ? { kind: 'backgroundTask', taskId: effectiveReport.taskId, status: effectiveReport.status }
            : undefined;
          const provenance: InputProvenance | undefined = source
            ? source
            : row.routine
              ? {
                  kind: 'routine',
                  automationId: row.routine.automationId,
                  runId: row.routine.runId,
                  name: row.routine.name,
                }
              : row.origin === 'pulse'
                ? { kind: 'pulse' }
                : undefined;
          if (inherited) {
            return {
              kind: 'inherited' as const,
              request: {
                requestId,
                message,
                images,
                files,
                status: inherited.status,
                entry: inherited.entry as EntryId,
                ...(inherited.answer !== undefined ? { answerEntryId: inherited.answer as EntryId } : {}),
                ...(source ? { source } : {}),
                ...(provenance ? { provenance } : {}),
              } satisfies Request,
            };
          }
          const record = await tx.submissionByRequest(conversation.id, requestId);
          const answerEntryId =
            record?.type === 'input' && record.status === 'done' ? record.answer : undefined;
          const answer = answerEntryId !== undefined ? await tx.entry(answerEntryId) : undefined;
          const truncation = assistantTruncation(answer);
          return {
            kind: 'live' as const,
            requestId,
            message,
            images,
            files,
            source,
            provenance,
            record,
            answerEntryId,
            answer,
            truncation,
          };
        }),
      ),
    context,
  );

  const cache = settlementCache(harness);
  const answers = rawRows.flatMap(item => item.kind === 'live' && item.answer && !item.truncation &&
    !cache.has(item.answer.id) ? [item.answer] : []);
  if (answers.length) {
    // A concurrent settlement may have landed after the caller read its entries.
    const latest = Math.max(...answers.map(item => item.id));
    const entries = options?.entries && (options.entries.at(-1)?.id ?? 0) > latest
      ? options.entries
      : await entriesRange(conversation, Math.min(...answers.map(item => item.id)) as EntryId);
    const feedback = collectFeedbackSettlements(entries);
    const tasks = await taskSettlements(conversation, answers);
    for (const answer of answers) {
      const id = answer.id;
      if (tasks.has(id) || feedback.has(id)) cache.set(id, tasks.get(id) ?? feedback.get(id));
    }
  }

  return Promise.all(
    rawRows.map(async item => {
      if (item.kind === 'inherited') return item.request;
      let override: 'failed' | 'cancelled' | undefined;
      if (item.answerEntryId !== undefined && !item.truncation) {
        override = settlementByAnswerId.get(item.answerEntryId)?.status ?? cache.get(item.answerEntryId);
      }
      return {
        requestId: item.requestId,
        message: item.message,
        images: item.images,
        files: item.files,
        status: turnStatus(item.record, item.answer, override),
        entry: item.record?.type === 'input' ? item.record.entry : undefined,
        ...(item.answerEntryId !== undefined ? { answerEntryId: item.answerEntryId } : {}),
        ...(item.truncation ? { truncation: item.truncation } : {}),
        ...(item.source ? { source: item.source } : {}),
        ...(item.provenance ? { provenance: item.provenance } : {}),
      };
    }),
  );
}

export async function placedSubmissionsOf(
  ctx: ModuleContext,
  conversation: Conversation,
  entries: readonly EntryRecord[],
): Promise<PlacedSubmissions | undefined> {
  if (!ctx.placedSubmissions) return undefined;
  const convIds = new Set<Conversation['id']>([conversation.id]);
  for (let i = 0; i < entries.length; i++) {
    convIds.add(entries[i]!.conversationId);
  }
  return ctx.placedSubmissions([...convIds]);
}

export function selectLatestPlacedTurn(admitted: readonly Request[]): Turn | undefined {
  const placed = admitted
    .filter((r): r is Request & { entry: EntryId } => r.entry !== undefined)
    .sort((a, b) => a.entry - b.entry);
  const picked = placed.at(-1) ?? admitted.at(-1);
  if (!picked) return undefined;
  const { requestId, message, images, files, status, entry, source, provenance } = picked;
  return {
    requestId,
    message,
    ...(images ? { images } : {}),
    ...(files?.length ? { files } : {}),
    status,
    placed: entry !== undefined,
    ...(source ? { source } : {}),
    ...(provenance ? { provenance } : {}),
  };
}

export async function wasConversationReviewAborted(params: {
  ctx: ModuleContext;
  conversation: Conversation;
  entries: readonly EntryRecord[];
  admitted: readonly Request[];
  live: LiveState | undefined;
  requestId: string;
  isChild?: boolean | undefined;
}): Promise<boolean> {
  const { ctx, conversation, entries, admitted, live, requestId, isChild } = params;
  const target = admitted.find(request => request.requestId === requestId);
  if (!target || target.answerEntryId === undefined) return false;
  const placedSubmissions = await placedSubmissionsOf(ctx, conversation, entries);
  const classification = classifyEntries(entries, {
    requests: admitted,
    live,
    placedSubmissions,
    isChild,
  });
  if (classification.abortedReviewAnswerEntryIds.has(target.answerEntryId)) {
    return true;
  }
  const evidenceDoc = await ctx.harness().snapshot(TurnEvidenceDoc, conversation.id, context);
  const override = evidenceDoc?.settlements.find(item => item.answerEntryId === target.answerEntryId);
  if (override?.status === 'cancelled') {
    return true;
  }
  const answerEntry = entries.find(entry => entry.id === target.answerEntryId);
  if (answerEntry?.byTaskId !== undefined) {
    const genTask = await ctx.harness().getTask(answerEntry.byTaskId, context);
    if (genTask?.state.status === 'terminal') {
      const outcomeStatus = genTask.state.outcome.status;
      if (outcomeStatus === 'aborted' || (outcomeStatus === 'faulted' && genTask.abortRequested)) {
        return true;
      }
    }
  }
  return false;
}

/** Reads a conversation's entries after `after`, oldest first. */
export async function entriesOf(conversation: Conversation, after?: number): Promise<EntryRecord[]> {
  const entries: EntryRecord[] = [];
  let cursor: Parameters<typeof conversation.entries>[2];
  do {
    const read = await conversation.entries(
      { order: 'ascending', ...(after === undefined ? {} : { minEntryId: (after + 1) as EntryId }) },
      500,
      cursor,
      context,
    );
    entries.push(...read.items);
    cursor = read.next;
  } while (cursor);
  return entries;
}

/** Reads a conversation's entries within `[minEntryId, maxEntryId]` inclusive, oldest first. */
export async function entriesRange(
  conversation: Conversation,
  minEntryId: EntryId,
  maxEntryId?: EntryId,
): Promise<EntryRecord[]> {
  if (maxEntryId !== undefined && maxEntryId < minEntryId) return [];
  const entries: EntryRecord[] = [];
  let cursor: Parameters<typeof conversation.entries>[2];
  do {
    const read = await conversation.entries(
      {
        order: 'ascending',
        minEntryId,
        ...(maxEntryId !== undefined ? { maxEntryId } : {}),
      },
      500,
      cursor,
      context,
    );
    entries.push(...read.items);
    cursor = read.next;
  } while (cursor);
  return entries;
}

function resolveProgressState(
  readiness: AgentReadiness,
  pending: boolean,
): 'unavailable' | 'working' | 'awaiting_configuration' | 'idle' {
  if (readiness === 'unavailable') return 'unavailable';
  if (!pending) return 'idle';
  return readiness === 'ready' ? 'working' : 'awaiting_configuration';
}

async function resolveQueuedInputs(
  conversation: Conversation,
  stored: Ledger,
  inboxItems: readonly InboxItem[],
  resolveLegacyReport?: (lookup: LegacyReportLookup) => InternalReportMeta | undefined,
): Promise<QueuedInput[]> {
  const queuedInbox = inboxItems.filter(
    (item): item is Extract<InboxItem, { mode: 'steer' | 'followUp' }> =>
      item.mode === 'steer' || item.mode === 'followUp',
  );
  if (queuedInbox.length === 0) return [];

  const bySubmissionId = await conversation.commit(async tx => {
    const map = new Map<SubmissionId, Ledger['requests'][number]>();
    for (const req of stored.requests) {
      if (req.inherited) continue;
      const record = await tx.submissionByRequest(conversation.id, req.requestId);
      if (record) map.set(record.id, req);
    }
    return map;
  }, context);

  const queued: QueuedInput[] = [];
  for (const item of queuedInbox) {
    const req = bySubmissionId.get(item.id);
    if (!req) continue;
    const resolvedReport =
      req.report ??
      (req.origin === undefined
        ? resolveLegacyReport?.({
            conversationId: stored.conversationId,
            requestId: req.requestId,
            message: req.message,
            images: req.images,
            files: req.files,
            mode: req.mode,
            inherited: Boolean(req.inherited),
          })
        : undefined);
    const source: MessageSource | undefined = resolvedReport
      ? { kind: 'backgroundTask', taskId: resolvedReport.taskId, status: resolvedReport.status }
      : item.entry?.kind === TASK_REPORT_ENTRY_KIND
        ? taskReportSource(item.entry.data)
        : undefined;
    const provenance: InputProvenance | undefined = source
      ? source
      : req.routine
        ? {
            kind: 'routine',
            automationId: req.routine.automationId,
            runId: req.routine.runId,
            name: req.routine.name,
          }
        : item.entry?.kind === ROUTINE_TRIGGER_ENTRY_KIND
          ? routineTriggerProvenance(item.entry.data)
          : req.origin === 'pulse'
            ? { kind: 'pulse' }
            : undefined;
    queued.push({
      requestId: req.requestId,
      message: req.message,
      mode: item.mode,
      ...(req.images ? { images: req.images } : {}),
      ...(req.files?.length ? { files: req.files } : {}),
      ...(source ? { source } : {}),
      ...(provenance ? { provenance } : {}),
    });
  }
  return queued;
}

async function materializeEntryImages(
  conversationId: string,
  entries: readonly EntryRecord[],
  admitted: readonly Request[],
  attachments: ReturnType<typeof storedImages>,
): Promise<void> {
  const requestOfEntry = new Map(
    admitted.flatMap(request =>
      request.entry === undefined ? [] : [[request.entry, request.requestId] as const],
    ),
  );

  for (const entry of entries) {
    for (const message of entry.model ?? []) {
      if (entry.kind !== 'pi.user' || message.role !== 'user' || !Array.isArray(message.content)) continue;
      const imageBlocks = (
        message.content as Array<{ type?: string; data?: string; mimeType?: string }>
      ).filter(
        (b): b is { type: 'image'; data: string; mimeType: string } =>
          b.type === 'image' && typeof b.data === 'string' && typeof b.mimeType === 'string',
      );
      if (!imageBlocks.length) continue;
      const key = requestOfEntry.get(entry.id) ?? `${conversationId}-entry-${entry.id}`;
      await attachments.materialize(key, imageBlocks).catch(() => {});
    }
  }
}

export async function buildConversationSnapshot(params: {
  conversationId: string;
  conversation: Conversation;
  stored: Ledger;
  admitted: Request[];
  page?: TranscriptPage | undefined;
  readiness: AgentReadiness;
  now: number;
  tool: ModuleContext['tool'];
  attachments: ReturnType<typeof storedImages>;
  resolveLegacyReport?: ((lookup: LegacyReportLookup) => InternalReportMeta | undefined) | undefined;
  placedSubmissions?:
    | ((entries: readonly EntryRecord[]) => Promise<PlacedSubmissions | undefined>)
    | undefined;
  isChild?: boolean | undefined;
}): Promise<Snapshot> {
  const {
    conversationId,
    conversation,
    stored,
    admitted,
    page,
    readiness,
    now,
    tool,
    attachments,
    resolveLegacyReport,
    placedSubmissions: loadPlacedSubmissions,
    isChild,
  } = params;
  const entries = await entriesOf(conversation);
  const placedSubmissions = loadPlacedSubmissions ? await loadPlacedSubmissions(entries) : undefined;
  const state = await conversation.watch(context, { min: 1, max: 1 });
  let live: LiveState;
  let inboxItems: InboxItem[];
  try {
    live = structuredClone((state.value.docs['pi.live'] ?? {}) as LiveState);
    inboxItems = structuredClone((state.value.docs['pi.inbox'] as InboxState | undefined)?.items ?? []);
  } finally {
    await state.stop();
  }

  const queued = await resolveQueuedInputs(conversation, stored, inboxItems, resolveLegacyReport);
  await materializeEntryImages(conversationId, entries, admitted, attachments);

  const { turns, items } = projectTranscript({
    entries,
    live,
    requests: admitted,
    tool,
    imagePathsFor: (requestId, entryId) =>
      attachments.paths(requestId ?? `${conversationId}-entry-${entryId}`),
    placedSubmissions,
    isChild,
  });

  const pending = turns.some(turn => turn.status === 'pending');
  return SnapshotSchema.parse({
    schemaVersion: 2,
    conversationId: stored.conversationId,
    turns,
    queued,
    ...transcriptPage(items, page),
    progress: {
      durable: false,
      observedAt: new Date(now).toISOString(),
      agent: readiness,
      state: resolveProgressState(readiness, pending),
    },
  });
}

function utf8ByteLength(str: string): number {
  const len = str.length;
  let bytes = 0;
  for (let i = 0; i < len; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) {
      bytes += 1;
    } else if (c < 0x800) {
      bytes += 2;
    } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < len) {
      const c2 = str.charCodeAt(i + 1);
      if (c2 >= 0xdc00 && c2 <= 0xdfff) {
        bytes += 4;
        i++;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function placedRequestsByEntry(admitted: readonly Request[]): Array<Request & { entry: EntryId }> {
  return admitted
    .filter((request): request is Request & { entry: EntryId } => request.entry !== undefined)
    .sort((a, b) => a.entry - b.entry);
}

function extractTypedText(content: string | readonly { type?: string; text?: string }[]): string {
  if (typeof content === 'string') return content;
  const first = content[0]?.type === 'text' ? (content[0].text ?? '') : '';
  return first.startsWith('<file path="') || first.startsWith('<directory path="') ? '' : first;
}

function extractAssistantText(content: readonly { type?: string; text?: string }[]): string {
  let out = '';
  for (let i = 0; i < content.length; i++) {
    const b = content[i]!;
    if (b.type === 'text' && b.text) {
      out = out ? out + '\n\n' + b.text : b.text;
    }
  }
  return out.trim();
}

function extractToolResultText(content: string | readonly { type?: string; text?: string }[]): string {
  if (typeof content === 'string') return content;
  const parts: string[] = [];
  for (let i = 0; i < content.length; i++) {
    const block = content[i]!;
    parts.push(block.type === 'text' ? (block.text ?? '') : '[image]');
  }
  return parts.join('\n');
}

export function buildRequestResult(
  entries: readonly EntryRecord[],
  request: Pick<Request, 'requestId' | 'status' | 'truncation' | 'answerEntryId'>,
  options?: {
    readonly candidateAnswerEntryIds?: ReadonlySet<EntryId> | undefined;
    readonly supersededAnswerEntryIds?: ReadonlySet<EntryId> | undefined;
    readonly finalAnswerEntryIds?: ReadonlySet<EntryId> | undefined;
  },
): RequestResult {
  const replyParts: string[] = [];
  const toolResults: RequestToolResult[] = [];
  const isPending = request.status === 'pending';
  const answerRoundCallIds = new Set<string>();
  if (!isPending && request.answerEntryId !== undefined) {
    const answerEntry = entries.find(entry => entry.id === request.answerEntryId);
    if (answerEntry?.kind === 'pi.assistant' && answerEntry.model) {
      for (const msg of answerEntry.model) {
        if (msg.role === 'assistant' && Array.isArray(msg.content)) {
          for (const block of msg.content as readonly { type?: string; id?: string }[]) {
            if (block.type === 'toolCall' && typeof block.id === 'string' && block.id) {
              answerRoundCallIds.add(block.id);
            }
          }
        }
      }
    }
  }
  let sawAssistant = false;
  let lastTruncation: TruncationKind | undefined;
  let finalAnswerText = '';
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    const model = entry.model;
    if (!model) continue;
    if (entry.kind === 'pi.assistant') {
      sawAssistant = true;
      lastTruncation = assistantTruncation(entry);
      if (isPending || options?.supersededAnswerEntryIds?.has(entry.id) || options?.candidateAnswerEntryIds?.has(entry.id)) continue;
      const isFinalEntry = options?.finalAnswerEntryIds?.has(entry.id) ?? false;
      let entryText = '';
      for (let m = 0; m < model.length; m++) {
        const msg = model[m]!;
        if (msg.role === 'assistant' && msg.stopReason !== 'aborted' && msg.stopReason !== 'error') {
          const text = extractAssistantText(msg.content as readonly { type?: string; text?: string }[]);
          if (text) {
            replyParts.push(text);
            entryText = entryText ? entryText + '\n\n' + text : text;
          }
        }
      }
      if (isFinalEntry && entryText) {
        finalAnswerText = entryText;
      }
    } else if (entry.kind === 'pi.tool-result') {
      for (let m = 0; m < model.length; m++) {
        const msg = model[m]!;
        if (msg.role === 'toolResult') {
          toolResults.push({
            callId: msg.toolCallId,
            name: msg.toolName,
            isError: Boolean(msg.isError),
            output: extractToolResultText(msg.content as string | readonly { type?: string; text?: string }[]),
            details: msg.details ?? null,
            ...(answerRoundCallIds.has(msg.toolCallId) ? { inAnswerRound: true } : {}),
          });
        }
      }
    }
  }
  const truncation = sawAssistant ? lastTruncation : request.truncation;
  const status = request.status === 'answered' && truncation ? 'failed' : request.status;
  const finalAnswer = !isPending && status === 'answered' && finalAnswerText ? finalAnswerText : undefined;
  return {
    requestId: request.requestId,
    status,
    reply: isPending ? '' : replyParts.join('\n\n'),
    ...(finalAnswer !== undefined ? { finalAnswer } : {}),
    toolResults,
    ...(truncation ? { truncation } : {}),
  };
}

export async function requestEntries(
  conversation: Conversation, admitted: readonly Request[], first: EntryId, answerBound: EntryId | undefined,
) {
  const next = admitted.flatMap(request => request.entry !== undefined && request.entry > first ? [request.entry] : [])
    .sort((a, b) => a - b)[0];
  const nextBound = next !== undefined ? ((next - 1) as EntryId) : undefined;
  const maxEntryId = answerBound !== undefined && nextBound !== undefined
    ? Math.min(answerBound, nextBound) as EntryId : answerBound ?? nextBound;
  const rawEntries = await entriesRange(conversation, first, maxEntryId);
  // When a turn ends via a tool with `control: { terminate: true }` (e.g. `plan_ready`,
  // `routine_report_silent`), Pi Durable records `record.answer` on the assistant entry that
  // emitted the tool call, while the terminating `pi.tool-result` entry sits immediately after it.
  if (
    answerBound !== undefined &&
    maxEntryId === answerBound &&
    (nextBound === undefined || answerBound < nextBound)
  ) {
    const answerEntry = rawEntries.find(entry => entry.id === answerBound);
    if (answerEntry?.kind === 'pi.assistant' && answerEntry.model) {
      const pendingCallIds = new Set<string>();
      for (const msg of answerEntry.model) {
        if (msg.role === 'assistant' && Array.isArray(msg.content)) {
          for (const block of msg.content as readonly { type?: string; id?: string }[]) {
            if (block.type === 'toolCall' && typeof block.id === 'string' && block.id) {
              pendingCallIds.add(block.id);
            }
          }
        }
      }
      if (pendingCallIds.size > 0) {
        const trailing = await conversation.entries(
          {
            order: 'ascending',
            minEntryId: (answerBound + 1) as EntryId,
            ...(nextBound !== undefined ? { maxEntryId: nextBound } : {}),
          },
          pendingCallIds.size + 4,
          undefined,
          context,
        );
        for (const entry of trailing.items) {
          if (entry.kind !== 'pi.tool-result') break;
          const matches = (entry.model ?? []).some(
            msg => msg.role === 'toolResult' && pendingCallIds.has(msg.toolCallId),
          );
          if (!matches) break;
          rawEntries.push(entry);
        }
      }
    }
  }
  return rawEntries;
}

export async function readConversationRequestResult(params: {
  conversation: Conversation;
  stored: Ledger;
  admitted: readonly Request[];
  live: LiveState | undefined;
  requestId: string;
  placedSubmissions?:
    | ((entries: readonly EntryRecord[]) => Promise<PlacedSubmissions | undefined>)
    | undefined;
  isChild?: boolean | undefined;
}): Promise<RequestResult> {
  const {
    conversation,
    stored,
    admitted,
    live,
    requestId,
    placedSubmissions: loadPlacedSubmissions,
    isChild,
  } = params;
  const target = admitted.find(request => request.requestId === requestId);
  if (!target) throw new Error('unknown_request');
  const admittedRow = stored.requests.find(row => row.requestId === requestId);
  const record = admittedRow?.inherited
    ? undefined
    : await conversation.commit(tx => tx.submissionByRequest(conversation.id, requestId), context);
  if (target.entry === undefined) {
    return { requestId, status: target.status, reply: '', toolResults: [] };
  }
  const answerBound =
    record?.type === 'input' && record.status === 'done'
      ? record.answer
      : (admittedRow?.inherited?.answer as EntryId | undefined);
  const rawEntries = await requestEntries(conversation, admitted, target.entry, answerBound);
  const placedSubmissions = loadPlacedSubmissions
    ? await loadPlacedSubmissions(rawEntries)
    : undefined;
  const boundaries = requestBoundaryEntries(rawEntries, admitted, placedSubmissions);
  const nextInputBoundary = nextBoundaryAfter(boundaries, target.entry);
  const entries = Number.isFinite(nextInputBoundary)
    ? rawEntries.filter(entry => entry.id < nextInputBoundary)
    : rawEntries;
  const classification = classifyEntries(entries, {
    requests: admitted,
    live,
    placedSubmissions,
    isChild,
  });
  return buildRequestResult(entries, target, {
    candidateAnswerEntryIds: classification.candidateAnswerEntryIds,
    supersededAnswerEntryIds: classification.supersededAnswerEntryIds,
    finalAnswerEntryIds: classification.finalAnswerEntryIds,
  });
}

export async function readConversationMessages(params: {
  conversation: Conversation;
  admitted: () => Promise<Request[]>;
  live: () => Promise<LiveState | undefined>;
  placedSubmissions?:
    | ((entries: readonly EntryRecord[]) => Promise<PlacedSubmissions | undefined>)
    | undefined;
  isChild?: boolean | undefined;
  after?: number | undefined;
}): Promise<{ messages: ConversationMessage[]; last: number | undefined }> {
  const {
    conversation,
    admitted: loadAdmitted,
    live: loadLive,
    placedSubmissions: loadPlacedSubmissions,
    isChild,
    after,
  } = params;
  if (after !== undefined) {
    const delta = await entriesOf(conversation, after);
    if (delta.length === 0) return { messages: [], last: after };
  }
  const [entries, admitted, liveState] = await Promise.all([
    entriesOf(conversation),
    loadAdmitted(),
    loadLive(),
  ]);
  const placedSubmissions = loadPlacedSubmissions ? await loadPlacedSubmissions(entries) : undefined;
  const yieldAnswerId = liveState?.run?.yield?.answer;
  const pendingEntries: EntryId[] = admitted
    .filter((r): r is Request & { entry: EntryId } => r.status === 'pending' && r.entry !== undefined)
    .map(r => r.entry);
  if (placedSubmissions && placedSubmissions.inputs.size > 0) {
    for (let i = 0; i < entries.length; i++) {
      const id = entries[i]!.id;
      if (placedSubmissions.inputs.get(id)?.status === 'placed') {
        pendingEntries.push(id);
      }
    }
  }
  const firstPendingReqEntry = pendingEntries.sort((a, b) => a - b)[0];
  let firstPendingAssistantId: EntryId | undefined;
  if (firstPendingReqEntry !== undefined) {
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i]!;
      if (e.id >= firstPendingReqEntry && e.kind === 'pi.assistant') {
        firstPendingAssistantId = e.id;
        break;
      }
    }
  }
  let holdBefore: EntryId | undefined;
  if (yieldAnswerId !== undefined && firstPendingAssistantId !== undefined) {
    holdBefore = Math.min(yieldAnswerId, firstPendingAssistantId) as EntryId;
  } else {
    holdBefore = yieldAnswerId ?? firstPendingAssistantId;
  }
  const minEntryId = after !== undefined ? ((after + 1) as EntryId) : undefined;
  const maxEntryId = holdBefore !== undefined ? ((holdBefore - 1) as EntryId) : undefined;
  const messages = messagesOf(entries, admitted, {
    live: liveState,
    placedSubmissions,
    isChild,
    ...(minEntryId !== undefined ? { minEntryId } : {}),
    ...(maxEntryId !== undefined ? { maxEntryId } : {}),
  });
  let last = after;
  for (let i = entries.length - 1; i >= 0; i--) {
    const id = entries[i]!.id;
    if (maxEntryId !== undefined && id > maxEntryId) continue;
    if (after === undefined || id > after) last = id;
    break;
  }
  return { messages, last };
}

export function buildEvidenceTurns(
  entries: readonly EntryRecord[],
  admitted: readonly Request[],
  stored: Ledger,
  live?: LiveState,
  placedSubmissions?: PlacedSubmissions,
  isChild?: boolean,
): EvidenceTurn[] {
  const classification = classifyEntries(entries, {
    requests: admitted,
    live,
    placedSubmissions,
    isChild,
  });
  const placed = placedRequestsByEntry(admitted);
  const boundaries = requestBoundaryEntries(entries, admitted, placedSubmissions);
  const storedById = new Map<string, Ledger['requests'][number]>();
  for (let i = 0; i < stored.requests.length; i++) {
    const r = stored.requests[i]!;
    storedById.set(r.requestId, r);
  }
  const turns: EvidenceTurn[] = [];
  let entryCursor = 0;

  for (let index = 0; index < placed.length; index++) {
    const request = placed[index]!;
    const reqEntry = request.entry;
    const nextEntry = nextBoundaryAfter(boundaries, reqEntry);
    const origin = storedById.get(request.requestId)?.origin;

    while (entryCursor < entries.length && entries[entryCursor]!.id < reqEntry) entryCursor++;
    let wivynRaw = '';
    while (entryCursor < entries.length && entries[entryCursor]!.id < nextEntry) {
      const entry = entries[entryCursor]!;
      if (
        entry.kind === 'pi.assistant' &&
        entry.model &&
        !classification.candidateAnswerEntryIds.has(entry.id) &&
        !classification.supersededAnswerEntryIds.has(entry.id)
      ) {
        for (let m = 0; m < entry.model.length; m++) {
          const msg = entry.model[m]!;
          if (msg.role === 'assistant') {
            const txt = extractAssistantText(msg.content as readonly { type?: string; text?: string }[]);
            if (txt) wivynRaw = wivynRaw ? wivynRaw + '\n\n' + txt : txt;
          }
        }
      }
      entryCursor++;
    }

    const isNonOwner =
      Boolean(isChild) ||
      origin === 'pulse' ||
      origin === 'backgroundTask' ||
      origin === 'routine' ||
      request.source?.kind === 'backgroundTask' ||
      request.provenance !== undefined;
    turns.push({
      requestId: request.requestId,
      entry: reqEntry,
      owner: isNonOwner ? '' : stripInner(request.message),
      wivyn: stripInner(wivynRaw),
    });
  }
  return turns;
}

export function buildSettledRuns(
  entries: readonly EntryRecord[],
  admitted: readonly Request[],
  stored: Ledger,
  live?: LiveState,
  placedSubmissions?: PlacedSubmissions,
  conversationOrigin?: 'owner' | 'pulse',
): SettledRun[] {
  const classification = classifyEntries(entries, {
    requests: admitted,
    live,
    placedSubmissions,
  });
  const placed = placedRequestsByEntry(admitted);
  const boundaries = requestBoundaryEntries(entries, admitted, placedSubmissions);
  const storedById = new Map<string, Ledger['requests'][number]>();
  for (let i = 0; i < stored.requests.length; i++) {
    const r = stored.requests[i]!;
    storedById.set(r.requestId, r);
  }
  const byEntry = new Map<number, string>();
  for (let i = 0; i < placed.length; i++) {
    const r = placed[i]!;
    byEntry.set(r.entry, r.message);
  }
  const runs: SettledRun[] = [];
  let entryCursor = 0;

  for (let i = 0; i < placed.length; i++) {
    const request = placed[i]!;
    if (request.status === 'pending') break;
    const admission = storedById.get(request.requestId);
    // Pre-mind admissions cannot become evidence through startup reconciliation.
    if (admission?.inherited || admission?.admittedAt === undefined) {
      continue;
    }

    const reqEntry = request.entry;
    const nextEntry = nextBoundaryAfter(boundaries, reqEntry);
    const classifiedKind = classification.inputKindByEntry.get(reqEntry);
    const runOrigin: 'owner' | 'pulse' | 'backgroundTask' | 'routine' | undefined =
      conversationOrigin === 'pulse' ||
      classifiedKind === 'pulse' ||
      admission.origin === 'pulse' ||
      request.provenance?.kind === 'pulse'
        ? 'pulse'
        : classifiedKind === 'routine' ||
            admission.origin === 'routine' ||
            admission.routine !== undefined ||
            request.provenance?.kind === 'routine'
          ? 'routine'
          : classifiedKind === 'backgroundTask' ||
              admission.origin === 'backgroundTask' ||
              admission.report !== undefined ||
              request.provenance?.kind === 'backgroundTask' ||
              request.source?.kind === 'backgroundTask'
            ? 'backgroundTask'
            : classifiedKind === 'owner' &&
                admission.origin === undefined &&
                admission.report === undefined &&
                admission.routine === undefined &&
                request.provenance === undefined &&
                request.source === undefined &&
                (placedSubmissions === undefined || placedSubmissions.inputs.has(reqEntry))
              ? 'owner'
              : undefined;
    if (!runOrigin) {
      continue;
    }
    const isNonOwner = runOrigin !== 'owner';

    while (entryCursor < entries.length && entries[entryCursor]!.id < reqEntry) entryCursor++;
    let throughEntry = reqEntry;
    let text = '';
    let wivynRaw = '';

    // Single-pass scan over entries in [reqEntry, nextEntry) — skips messagesOf() and 400+ Date.toISOString() calls.
    while (entryCursor < entries.length && entries[entryCursor]!.id < nextEntry) {
      const entry = entries[entryCursor]!;
      throughEntry = entry.id;
      const model = entry.model;
      if (model) {
        if (entry.kind === 'pi.user' && !isNonOwner && classification.inputKindByEntry.get(entry.id) === 'owner') {
          for (let m = 0; m < model.length; m++) {
            const msg = model[m]!;
            if (msg.role === 'user') {
              const raw = byEntry.has(entry.id)
                ? byEntry.get(entry.id)!
                : extractTypedText(msg.content as string | readonly { type?: string; text?: string }[]);
              const t = raw.trim();
              if (t) text = text ? text + '\n' + t : t;
            }
          }
        } else if (
          entry.kind === 'pi.assistant' &&
          !classification.candidateAnswerEntryIds.has(entry.id) &&
          !classification.supersededAnswerEntryIds.has(entry.id)
        ) {
          for (let m = 0; m < model.length; m++) {
            const msg = model[m]!;
            if (msg.role === 'assistant') {
              const t = extractAssistantText(msg.content as readonly { type?: string; text?: string }[]);
              if (t) {
                text = text ? text + '\n' + t : t;
                wivynRaw = wivynRaw ? wivynRaw + '\n\n' + t : t;
              }
            }
          }
        }
      }
      entryCursor++;
    }

    runs.push({
      at: admission.admittedAt,
      requestId: request.requestId,
      entry: reqEntry,
      throughEntry,
      text,
      tokens: utf8ByteLength(text),
      owner: isNonOwner ? '' : stripInner(request.message),
      wivyn: stripInner(wivynRaw),
      attachments: Boolean(request.images || request.files?.length),
      origin: runOrigin,
    });
  }

  return runs;
}
