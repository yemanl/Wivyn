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
  type QueuedInput,
  type Snapshot,
  SnapshotSchema,
  type TranscriptPage,
} from '@wivyn/protocol';
import type { EvidenceTurn } from '../../runtime/mind.js';
import { stripInner } from '../../runtime/mind-text.js';
import { BACKGROUND_CONTEXT as context, type ModuleContext } from '../../runtime/module.js';
import type { storedImages } from './input.js';
import type { Ledger } from './registry.js';
import { messagesOf, projectTranscript, type Request, transcriptPage } from './transcript.js';
import type { SettledRun } from './types.js';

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
    queued.push({
      requestId: req.requestId,
      message: req.message,
      mode: item.mode,
      ...(req.images ? { images: req.images } : {}),
      ...(req.files?.length ? { files: req.files } : {}),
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
}): Promise<Snapshot> {
  const { conversationId, conversation, stored, admitted, page, readiness, now, tool, attachments } = params;
  const entries = await entriesOf(conversation);
  const state = await conversation.viewState(context);
  let live: LiveState;
  let inboxItems: InboxItem[];
  try {
    live = structuredClone((state.value.docs['pi.live'] ?? {}) as LiveState);
    inboxItems = structuredClone((state.value.docs['pi.inbox'] as InboxState | undefined)?.items ?? []);
  } finally {
    state.dispose();
  }

  const queued = await resolveQueuedInputs(conversation, stored, inboxItems);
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

export function buildEvidenceTurns(
  entries: readonly EntryRecord[],
  admitted: readonly Request[],
  stored: Ledger,
): EvidenceTurn[] {
  const messages = messagesOf(entries, admitted);
  const turns: EvidenceTurn[] = [];
  for (let index = 0; index < admitted.length; index++) {
    const request = admitted[index]!;
    if (request.entry === undefined) continue;
    const nextEntry = admitted.slice(index + 1).find(r => r.entry !== undefined)?.entry ?? Infinity;
    const origin = stored.requests.find(row => row.requestId === request.requestId)?.origin;
    const wivynText = messages
      .filter(m => m.role === 'wivyn' && m.entry >= request.entry! && m.entry < nextEntry)
      .map(m => m.text)
      .join('\n\n');
    turns.push({
      requestId: request.requestId,
      entry: request.entry,
      owner: origin === 'pulse' ? '' : stripInner(request.message),
      wivyn: stripInner(wivynText),
    });
  }
  return turns;
}

export function buildSettledRuns(
  entries: readonly EntryRecord[],
  admitted: readonly Request[],
  stored: Ledger,
): SettledRun[] {
  const inherited = new Set<string>(stored.requests.filter(r => r.inherited).map(r => r.requestId));
  const messages = messagesOf(entries, admitted);
  const runs: SettledRun[] = [];

  for (let i = 0; i < admitted.length; i++) {
    const request = admitted[i]!;
    if (request.status === 'pending') break;
    const admission = stored.requests.find(row => row.requestId === request.requestId);
    // Pre-mind admissions cannot become evidence through startup reconciliation.
    if (
      request.entry === undefined ||
      inherited.has(request.requestId) ||
      admission?.admittedAt === undefined
    ) {
      continue;
    }

    const nextEntry = admitted.slice(i + 1).find(r => r.entry !== undefined)?.entry ?? Infinity;
    const range = entries.filter(e => e.id >= request.entry! && e.id < nextEntry);
    const throughEntry = range.at(-1)?.id ?? request.entry;
    const text = messages
      .filter(m => m.entry >= request.entry! && m.entry <= throughEntry)
      .map(m => m.text)
      .join('\n');
    const wivyn = stripInner(
      messages
        .filter(m => m.entry >= request.entry! && m.entry <= throughEntry && m.role === 'wivyn')
        .map(m => m.text)
        .join('\n\n'),
    );
    runs.push({
      at: admission.admittedAt,
      requestId: request.requestId,
      entry: request.entry,
      throughEntry,
      text,
      tokens: Buffer.byteLength(text, 'utf8'),
      owner: admission.origin === 'pulse' ? '' : stripInner(request.message),
      wivyn,
      attachments: Boolean(request.images || request.files?.length),
    });
  }

  return runs;
}
