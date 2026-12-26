import type {
  Conversation,
  EntryId,
  EntryRecord,
  InboxItem,
  InboxState,
  LiveState,
  SubmissionId,
} from '@earendil-works/pi-durable';
import {
  type AgentReadiness,
  type MessageSource,
  type QueuedInput,
  type Snapshot,
  SnapshotSchema,
  type TranscriptPage,
} from '@wivyn/protocol';
import type { EvidenceTurn } from '../../runtime/mind.js';
import { stripInner } from '../../runtime/mind-text.js';
import { BACKGROUND_CONTEXT as context, type ModuleContext } from '../../runtime/module.js';
import type { storedImages } from './input.js';
import { type Ledger, TASK_REPORT_ENTRY_KIND } from './registry.js';
import {
  assistantTruncation,
  projectTranscript,
  type Request,
  taskReportSource,
  transcriptPage,
  type TruncationKind,
} from './transcript.js';
import type { InternalReportMeta, LegacyReportLookup, RequestResult, RequestToolResult, SettledRun } from './types.js';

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
    queued.push({
      requestId: req.requestId,
      message: req.message,
      mode: item.mode,
      ...(req.images ? { images: req.images } : {}),
      ...(req.files?.length ? { files: req.files } : {}),
      ...(source ? { source } : {}),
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
  } = params;
  const entries = await entriesOf(conversation);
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
  request: Pick<Request, 'requestId' | 'status' | 'truncation'>,
): RequestResult {
  const replyParts: string[] = [];
  const toolResults: RequestToolResult[] = [];
  let sawAssistant = false;
  let lastTruncation: TruncationKind | undefined;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    const model = entry.model;
    if (!model) continue;
    if (entry.kind === 'pi.assistant') {
      sawAssistant = true;
      lastTruncation = assistantTruncation(entry);
      for (let m = 0; m < model.length; m++) {
        const msg = model[m]!;
        if (msg.role === 'assistant' && msg.stopReason !== 'aborted' && msg.stopReason !== 'error') {
          const text = extractAssistantText(msg.content as readonly { type?: string; text?: string }[]);
          if (text) replyParts.push(text);
        }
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
          });
        }
      }
    }
  }
  const truncation = sawAssistant ? lastTruncation : request.truncation;
  const status = request.status === 'answered' && truncation ? 'failed' : request.status;
  return {
    requestId: request.requestId,
    status,
    reply: replyParts.join('\n\n'),
    toolResults,
    ...(truncation ? { truncation } : {}),
  };
}

export function buildEvidenceTurns(
  entries: readonly EntryRecord[],
  admitted: readonly Request[],
  stored: Ledger,
): EvidenceTurn[] {
  const placed = placedRequestsByEntry(admitted);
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
    const nextEntry = index + 1 < placed.length ? placed[index + 1]!.entry : Infinity;
    const origin = storedById.get(request.requestId)?.origin;

    while (entryCursor < entries.length && entries[entryCursor]!.id < reqEntry) entryCursor++;
    let wivynRaw = '';
    while (entryCursor < entries.length && entries[entryCursor]!.id < nextEntry) {
      const entry = entries[entryCursor]!;
      if (entry.kind === 'pi.assistant' && entry.model) {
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
      origin === 'pulse' || origin === 'backgroundTask' || request.source?.kind === 'backgroundTask';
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
): SettledRun[] {
  const placed = placedRequestsByEntry(admitted);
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
    const nextEntry = i + 1 < placed.length ? placed[i + 1]!.entry : Infinity;
    const isBackgroundTask =
      admission.origin === 'backgroundTask' || request.source?.kind === 'backgroundTask';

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
        if (entry.kind === 'pi.user' && !isBackgroundTask) {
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
        } else if (entry.kind === 'pi.assistant') {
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
      owner: admission.origin === 'pulse' || isBackgroundTask ? '' : stripInner(request.message),
      wivyn: stripInner(wivynRaw),
      attachments: Boolean(request.images || request.files?.length),
    });
  }

  return runs;
}
