import {
  type ConversationId,
  type EntryRecord,
  InboxDoc,
  type InboxItem,
  LiveDoc,
  type SubmissionId,
  type SubmissionRecord,
  type TaskId,
} from '@earendil-works/pi-durable';
import {
  BACKGROUND_CONTEXT,
  defineDoc,
  type ModuleContext,
  ModuleError,
} from '../../runtime/module.js';
import type { AutomationsStore } from './store.js';

const ROUTINE_TRIGGER_ENTRY_KIND = 'wivyn.routine-trigger' as const;

type AdmissionsReadState = {
  conversationId: string;
  requests: {
    requestId: string;
    message: string;
    origin?: 'pulse' | 'backgroundTask' | 'routine';
    routine?: { automationId?: string; runId?: string };
  }[];
};

const AdmissionsReadDoc = defineDoc<AdmissionsReadState>({
  kind: 'wivyn.admissions',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  initial: () => ({ conversationId: '', requests: [] }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
});

const RegistryReadDoc = defineDoc<{
  conversations: { conversationId: string; nativeId: number }[];
}>({
  kind: 'wivyn.conversations',
  version: 1,
  scope: 'session',
  initial: () => ({ conversations: [] }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
});

/** Legacy prompt marker persisted in every retired `code_dry_run` routine submission. */
export const LEGACY_CODE_DRY_RUN_MARKER = '[Automation mode: code_dry_run]';

type RoutineProvenanceInfo = {
  readonly hasRoutineProvenance: boolean;
  readonly hasLegacyDryRunMarker: boolean;
  readonly automationId?: string | undefined;
  readonly runId?: string | undefined;
  readonly publicConversationId?: string | undefined;
};

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map(part => extractTextFromContent(part)).filter(Boolean).join('\n');
  }
  if (content && typeof content === 'object') {
    const obj = content as Record<string, unknown>;
    if (typeof obj.text === 'string') return obj.text;
    if ('content' in obj) return extractTextFromContent(obj.content);
  }
  return '';
}

function extractEntryUserText(entry: EntryRecord | undefined): string {
  if (!entry?.model?.length) return '';
  const parts: string[] = [];
  for (const msg of entry.model) {
    if (msg.role === 'user') {
      const text = extractTextFromContent(msg.content);
      if (text) parts.push(text);
    }
  }
  return parts.join('\n');
}

function readRoutineData(data: unknown): { automationId?: string; runId?: string } | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const obj = data as Record<string, unknown>;
  const automationId = typeof obj.automationId === 'string' && obj.automationId ? obj.automationId : undefined;
  const runId = typeof obj.runId === 'string' && obj.runId ? obj.runId : undefined;
  if (!automationId && !runId) return undefined;
  return {
    ...(automationId ? { automationId } : {}),
    ...(runId ? { runId } : {}),
  };
}

/**
 * Settles retired `code_dry_run` routine obligations persisted in `automation_retired_cleanup`,
 * and independently discovers outstanding Pi submissions belonging to deleted `code_dry_run`
 * routines via persisted routine provenance (`wivyn.routine-trigger` / routine `Admissions`)
 * combined with the legacy execution marker (`[Automation mode: code_dry_run]`).
 *
 * - Scopes cancellation strictly to the resolved native conversation + `request_id` (or
 *   verified routine provenance when `conversation_id` is unavailable).
 * - Withdraws ONLY queued Pi submissions matching a retired obligation.
 * - Marks ONLY the active run task (and its owned descendants) containing a placed retired
 *   submission for abort, preserving unrelated owner inputs in the same conversation.
 * - Clears each cleanup record only after confirmed post-resume settlement (never during pre-resume
 *   so `conversations/recovery.ts` still sees the obligation before pruning unsubmitted admissions).
 */
export async function cleanupRetiredDryRuns(
  ctx: ModuleContext,
  store: AutomationsStore,
  options: { readonly preResume: boolean; readonly isStopped?: () => boolean },
): Promise<{ readonly unresolved: boolean }> {
  const harness = ctx.harness();
  const conversations = ctx.has('conversations') ? ctx.use('conversations') : undefined;
  const inspection = await harness.inspect(BACKGROUND_CONTEXT);

  const inboxCache = new Map<ConversationId, readonly InboxItem[]>();
  type AdmissionsSnapshot =
    | Readonly<{
        readonly conversationId: string;
        readonly requests: readonly {
          readonly requestId: string;
          readonly message: string;
          readonly origin?: string | undefined;
          readonly routine?:
            | { readonly automationId?: string | undefined; readonly runId?: string | undefined }
            | undefined;
        }[];
      }>
    | undefined;
  const admissionsCache = new Map<ConversationId, AdmissionsSnapshot>();
  const provenanceCache = new Map<string, RoutineProvenanceInfo>();
  let registryPromise:
    | Promise<{
        readonly byPublic: ReadonlyMap<string, ConversationId>;
        readonly byNative: ReadonlyMap<ConversationId, string>;
      }>
    | undefined;

  const getRegistryMaps = () => {
    if (!registryPromise) {
      registryPromise = harness
        .snapshot(RegistryReadDoc, BACKGROUND_CONTEXT)
        .then(doc => {
          const byPublic = new Map<string, ConversationId>();
          const byNative = new Map<ConversationId, string>();
          for (const item of doc?.conversations ?? []) {
            const nativeId = item.nativeId as ConversationId;
            byPublic.set(item.conversationId, nativeId);
            byNative.set(nativeId, item.conversationId);
          }
          return { byPublic, byNative };
        })
        .catch(() => ({
          byPublic: new Map<string, ConversationId>(),
          byNative: new Map<ConversationId, string>(),
        }));
    }
    return registryPromise;
  };

  const getInboxItems = async (conversationId: ConversationId): Promise<readonly InboxItem[]> => {
    const cached = inboxCache.get(conversationId);
    if (cached) return cached;
    const inbox = await harness.snapshot(InboxDoc, conversationId, BACKGROUND_CONTEXT).catch(() => undefined);
    const items = inbox?.items ?? [];
    inboxCache.set(conversationId, items);
    return items;
  };

  const getAdmissions = async (conversationId: ConversationId): Promise<AdmissionsSnapshot> => {
    if (admissionsCache.has(conversationId)) return admissionsCache.get(conversationId);
    const doc = await harness.snapshot(AdmissionsReadDoc, conversationId, BACKGROUND_CONTEXT).catch(() => undefined);
    admissionsCache.set(conversationId, doc);
    return doc;
  };

  const resolveNativeConversationId = async (
    publicConversationId: string,
  ): Promise<ConversationId | undefined> => {
    if (conversations) {
      const resolved = await conversations.resolve(publicConversationId).catch(() => undefined);
      if (resolved) return resolved.id;
    }
    return (await getRegistryMaps()).byPublic.get(publicConversationId);
  };

  const resolvePublicConversationId = async (
    nativeConversationId: ConversationId,
  ): Promise<string | undefined> => {
    if (conversations) {
      const id = await conversations.idOf(nativeConversationId).catch(() => undefined);
      if (id) return id;
    }
    return (await getRegistryMaps()).byNative.get(nativeConversationId);
  };

  const inspectSubmission = async (sub: SubmissionRecord): Promise<RoutineProvenanceInfo> => {
    const cacheKey = `${sub.conversationId}:${sub.id}`;
    const cached = provenanceCache.get(cacheKey);
    if (cached) return cached;

    if (sub.type !== 'input') {
      const empty: RoutineProvenanceInfo = {
        hasRoutineProvenance: false,
        hasLegacyDryRunMarker: false,
      };
      provenanceCache.set(cacheKey, empty);
      return empty;
    }

    const admissions = await getAdmissions(sub.conversationId);
    const admitted = sub.requestId
      ? admissions?.requests.find(req => req.requestId === sub.requestId)
      : undefined;

    let inboxItem: Exclude<InboxItem, { mode: 'write' }> | undefined;
    let placedEntry: EntryRecord | undefined;

    if (sub.status === 'queued') {
      const items = await getInboxItems(sub.conversationId);
      const found = items.find(item => item.id === sub.id);
      if (found && found.mode !== 'write') inboxItem = found;
    } else if (sub.status === 'placed' && sub.entry !== undefined) {
      const conv = await harness.conversation(sub.conversationId, BACKGROUND_CONTEXT).catch(() => undefined);
      if (conv) {
        const page = await conv
          .entries({ minEntryId: sub.entry, maxEntryId: sub.entry }, 1, undefined, BACKGROUND_CONTEXT)
          .catch(() => undefined);
        placedEntry = page?.items.find(item => item.id === sub.entry);
      }
    }

    const inboxRoutine =
      inboxItem?.entry?.kind === ROUTINE_TRIGGER_ENTRY_KIND ? readRoutineData(inboxItem.entry.data) : undefined;
    const entryRoutine =
      placedEntry?.kind === ROUTINE_TRIGGER_ENTRY_KIND ? readRoutineData(placedEntry.data) : undefined;
    const admittedRoutine = admitted?.origin === 'routine' ? admitted.routine : undefined;

    const hasRoutineProvenance =
      inboxItem?.entry?.kind === ROUTINE_TRIGGER_ENTRY_KIND ||
      placedEntry?.kind === ROUTINE_TRIGGER_ENTRY_KIND ||
      admitted?.origin === 'routine';

    const hasLegacyDryRunMarker =
      (inboxItem ? extractTextFromContent(inboxItem.content).includes(LEGACY_CODE_DRY_RUN_MARKER) : false) ||
      (placedEntry ? extractEntryUserText(placedEntry).includes(LEGACY_CODE_DRY_RUN_MARKER) : false) ||
      (admitted?.origin === 'routine' && admitted.message.includes(LEGACY_CODE_DRY_RUN_MARKER));

    const publicConversationId =
      admissions?.conversationId ?? (await resolvePublicConversationId(sub.conversationId));

    const info: RoutineProvenanceInfo = {
      hasRoutineProvenance,
      hasLegacyDryRunMarker,
      automationId: inboxRoutine?.automationId ?? entryRoutine?.automationId ?? admittedRoutine?.automationId,
      runId: inboxRoutine?.runId ?? entryRoutine?.runId ?? admittedRoutine?.runId,
      publicConversationId,
    };
    provenanceCache.set(cacheKey, info);
    return info;
  };

  // Discover orphaned retired `code_dry_run` submissions whose automation rows were deleted before restart.
  const discoveredByRunId = new Map<string, { conversationId: ConversationId; submissionId: SubmissionId }>();
  for (const sub of inspection.submissions) {
    if (options.isStopped?.()) return { unresolved: true };
    if (sub.type !== 'input' || (sub.status !== 'queued' && sub.status !== 'placed')) continue;
    const info = await inspectSubmission(sub);
    if (!info.hasRoutineProvenance || !info.hasLegacyDryRunMarker) continue;
    const runId =
      info.runId ??
      (sub.requestId
        ? `discovered:${sub.conversationId}:${sub.requestId}`
        : `discovered:${sub.conversationId}:${sub.id}`);
    store.recordRetiredCleanup({
      runId,
      automationId: info.automationId ?? 'deleted',
      conversationId: info.publicConversationId ?? null,
      requestId: sub.requestId ?? null,
    });
    discoveredByRunId.set(runId, { conversationId: sub.conversationId, submissionId: sub.id });
  }

  const rows = store.listRetiredCleanups();
  if (rows.length === 0) return { unresolved: false };

  let unresolved = false;

  const collectOwnedTasks = (rootTaskId: TaskId): TaskId[] => {
    const ids = new Set<TaskId>([rootTaskId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const task of inspection.tasks) {
        if (
          !ids.has(task.record.id) &&
          task.record.owner !== undefined &&
          ids.has(task.record.owner)
        ) {
          ids.add(task.record.id);
          grew = true;
        }
      }
    }
    return [...ids];
  };

  for (const row of rows) {
    if (options.isStopped?.()) return { unresolved: true };
    const discovered = discoveredByRunId.get(row.runId);
    if (!row.requestId && !discovered) {
      if (!options.preResume) store.clearRetiredCleanup(row.runId);
      continue;
    }

    const matchingSubs: SubmissionRecord[] = [];
    if (row.requestId) {
      if (row.conversationId) {
        const targetNativeId = await resolveNativeConversationId(row.conversationId);
        if (targetNativeId !== undefined) {
          for (const sub of inspection.submissions) {
            if (sub.conversationId === targetNativeId && sub.requestId === row.requestId) {
              matchingSubs.push(sub);
            }
          }
        }
      } else {
        for (const sub of inspection.submissions) {
          if (sub.requestId !== row.requestId) continue;
          const info = await inspectSubmission(sub);
          if (!info.hasRoutineProvenance) continue;
          const matchesRun = info.runId !== undefined ? info.runId === row.runId : undefined;
          const matchesAutomation =
            info.automationId !== undefined ? info.automationId === row.automationId : undefined;
          if (
            matchesRun === true ||
            (matchesRun === undefined && (matchesAutomation === true || info.hasLegacyDryRunMarker))
          ) {
            matchingSubs.push(sub);
          }
        }
      }
    } else if (discovered) {
      const sub = inspection.submissions.find(
        item => item.conversationId === discovered.conversationId && item.id === discovered.submissionId,
      );
      if (sub) matchingSubs.push(sub);
    }

    let settled = true;

    for (const sub of matchingSubs) {
      if (sub.status === 'queued') {
        await harness.abortSubmission(sub.id, BACKGROUND_CONTEXT, sub.conversationId);
        if (options.preResume) {
          settled = false;
        } else {
          const handle = await harness.submission(sub.id, BACKGROUND_CONTEXT);
          const next = await handle?.status(BACKGROUND_CONTEXT).catch(() => undefined);
          if (next && next.status !== 'done' && next.status !== 'unanswered') {
            settled = false;
          }
        }
      } else if (sub.status === 'placed') {
        const live = await harness.snapshot(LiveDoc, sub.conversationId, BACKGROUND_CONTEXT);
        if (live?.run?.inputs.includes(sub.id) && live.run.taskId !== undefined) {
          for (const taskId of collectOwnedTasks(live.run.taskId)) {
            await harness.abortTask(taskId, BACKGROUND_CONTEXT);
          }
          settled = false;
        } else {
          // Placed submission without matching live run: verify terminal status via handle.
          const handle = await harness.submission(sub.id, BACKGROUND_CONTEXT);
          const state = await handle?.status(BACKGROUND_CONTEXT).catch(() => undefined);
          if (!state || (state.status !== 'done' && state.status !== 'unanswered')) {
            settled = false;
          }
        }
      }
    }

    // Double-check via conversations API when a conversationId is known and no active inspection
    // entry matched (handles submissions already settled or held in conversation storage).
    if (settled && !options.preResume && row.conversationId && row.requestId && conversations) {
      try {
        const sub = await conversations.submission(row.conversationId, row.requestId);
        if (sub) {
          const state = await sub.status(BACKGROUND_CONTEXT);
          if (state.status !== 'done' && state.status !== 'unanswered') {
            await sub.abort(BACKGROUND_CONTEXT).catch(() => {});
            const after = await sub.status(BACKGROUND_CONTEXT).catch(() => undefined);
            if (!after || (after.status !== 'done' && after.status !== 'unanswered')) {
              settled = false;
            }
          }
        }
      } catch (error) {
        if (!(error instanceof ModuleError && error.code === 'unknown_conversation')) {
          settled = false;
        }
      }
    }

    if (options.preResume) {
      // Keep obligation persisted until post-resume confirms settlement and `recoverPendingAdmissions`
      // has pruned any unsubmitted admission from `Admissions`.
      continue;
    }

    if (settled) {
      store.clearRetiredCleanup(row.runId);
    } else {
      unresolved = true;
    }
  }

  return { unresolved };
}
