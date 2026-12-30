import { TurnEvidenceDoc } from './evidence.js';
import { randomUUID } from 'node:crypto';
import type { ModelThinkingLevel } from '@earendil-works/pi-ai';
import { type Conversation, configure, type EntryId, type Tx } from '@earendil-works/pi-durable';
import {
  type ConversationMetadata,
  ConversationMetadataSchema,
  ConversationTitleSchema,
  ModuleError,
} from '@wivyn/protocol';
import { BACKGROUND_CONTEXT as context, type ModuleContext } from '../../runtime/module.js';
import {
  Admissions,
  type AdmittedSnapshot,
  type Entry,
  type Inherited,
  type Ledger,
  newEntry,
  Registry,
  RegistrySchema,
  Selection,
} from './registry.js';
import { sanitizeRetiredPlanInTx } from './retired-plan-migration.js';
import type { Request } from './transcript.js';
import type { InternalReportMeta, LegacyReportLookup } from './types.js';

export type ForkOptions = {
  forkConversationId?: string | undefined;
  select?: boolean | undefined;
  inclusive?: boolean | undefined;
};

export type ForkDependencies = {
  ctx: ModuleContext;
  registry: () => Promise<{ conversations: Entry[] }>;
  find: (conversationId: string, children?: boolean) => Promise<{ entry: Entry; conversation: Conversation }>;
  ledger: (conversation: Conversation) => Promise<Ledger>;
  requests: (conversation: Conversation) => Promise<Request[]>;
  isWorking: (conversationId: string) => boolean;
  configureOne: (conversation: Conversation) => Promise<void>;
  publicEntry: (entry: Entry) => ConversationMetadata;
  resolveLegacyReport?: ((lookup: LegacyReportLookup) => InternalReportMeta | undefined) | undefined;
  changed: (conversationId: string) => void;
};

export type PlacedRequest = Request & { entry: EntryId };

/**
 * Partitions admitted requests for a fork (or rewind) at `cutIndex` using placed entry order rather than
 * admission order, handling unplaced requests separately.
 *
 * Invariant: every request in `kept` is placed and its `entry` precedes `nextPlacedAfterCut.entry`
 * (if any), so inherited ledger entries always match the exact entries present in the forked history.
 */
export function partitionForkRequests(
  all: readonly Request[],
  cutIndex: number,
  inclusive: boolean,
): {
  kept: PlacedRequest[];
  undone: Request[];
  nextPlacedAfterCut: PlacedRequest | undefined;
  hasPlacedBeforeCut: boolean;
} {
  const cut = all[cutIndex]!;
  const placed = all
    .filter((item): item is PlacedRequest => item.entry !== undefined)
    .sort((a, b) => a.entry - b.entry);
  const unplacedAfter = all
    .slice(inclusive ? cutIndex + 1 : cutIndex)
    .filter(item => item.entry === undefined);

  if (cut.entry !== undefined) {
    const placedIdx = placed.findIndex(item => item.requestId === cut.requestId);
    const keptCount = inclusive ? placedIdx + 1 : placedIdx;
    const kept = placed.slice(0, keptCount);
    const undonePlaced = placed.slice(keptCount);
    return {
      kept,
      undone: [...undonePlaced, ...unplacedAfter],
      nextPlacedAfterCut: placed[keptCount],
      hasPlacedBeforeCut: placedIdx > 0,
    };
  }

  // An unplaced request (stopped steer/follow-up) owns no history: anchor to the latest placed
  // request admitted before it, or yield an empty conversation if none reached history.
  const priorPlaced = all
    .slice(0, cutIndex)
    .filter((item): item is PlacedRequest => item.entry !== undefined);
  if (priorPlaced.length === 0) {
    return {
      kept: [],
      undone: [...placed, ...unplacedAfter],
      nextPlacedAfterCut: placed[0],
      hasPlacedBeforeCut: false,
    };
  }
  const anchorEntry = Math.max(...priorPlaced.map(item => item.entry));
  const kept = placed.filter(item => item.entry <= anchorEntry);
  const undonePlaced = placed.filter(item => item.entry > anchorEntry);
  return {
    kept,
    undone: [...undonePlaced, ...unplacedAfter],
    nextPlacedAfterCut: undonePlaced[0],
    hasPlacedBeforeCut: true,
  };
}

async function resolveForkCutEntry(
  conversation: Conversation,
  cutEntry: EntryId | undefined,
  partition: ReturnType<typeof partitionForkRequests>,
  inclusive: boolean,
): Promise<EntryId | undefined> {
  if (!inclusive && cutEntry !== undefined) {
    // The last entry before the message; a fork includes the entry it is made at.
    return (await conversation.entries({ maxEntryId: (cutEntry - 1) as EntryId }, 1, undefined, context))
      .items[0]?.id;
  }
  if (cutEntry === undefined && !partition.hasPlacedBeforeCut) {
    return undefined;
  }
  if (partition.nextPlacedAfterCut !== undefined) {
    return (
      await conversation.entries(
        { maxEntryId: (partition.nextPlacedAfterCut.entry - 1) as EntryId },
        1,
        undefined,
        context,
      )
    ).items[0]?.id;
  }
  return (await conversation.entries({}, 1, undefined, context)).items[0]?.id;
}

function collectInheritedRequests(
  kept: readonly PlacedRequest[],
  storedLedger: Ledger,
  resolveLegacyReport?: (lookup: LegacyReportLookup) => InternalReportMeta | undefined,
  at?: EntryId,
) {
  // Requests that never reached the history (stopped while queued) have nothing to carry over.
  return kept.map(item => {
    const raw = storedLedger.requests.find(r => r.requestId === item.requestId);
    const resolvedReport =
      raw?.report ??
      (raw && raw.origin === undefined
        ? resolveLegacyReport?.({
            conversationId: storedLedger.conversationId,
            requestId: raw.requestId,
            message: raw.message,
            images: raw.images,
            files: raw.files,
            mode: raw.mode,
            inherited: Boolean(raw.inherited),
          })
        : undefined);
    const resolvedOrigin = raw?.origin ?? (resolvedReport ? 'backgroundTask' : undefined);
    const snapshot: AdmittedSnapshot | undefined = raw?.snapshot
      ? {
          ...(raw.snapshot.projectCwd !== undefined ? { projectCwd: raw.snapshot.projectCwd } : {}),
          ...(raw.snapshot.model ? { model: raw.snapshot.model } : {}),
          ...(raw.snapshot.thinkingLevel ? { thinkingLevel: raw.snapshot.thinkingLevel } : {}),
        }
      : undefined;
    const inheritedAnswer =
      item.answerEntryId !== undefined && (at === undefined || item.answerEntryId <= at)
        ? item.answerEntryId
        : undefined;
    return {
      requestId: item.requestId,
      message: item.message,
      ...(item.images ? { images: item.images } : {}),
      ...(item.files?.length ? { files: item.files } : {}),
      ...(raw?.mode ? { mode: raw.mode } : {}),
      ...(resolvedOrigin ? { origin: resolvedOrigin } : {}),
      ...(resolvedReport ? { report: resolvedReport } : {}),
      ...(raw?.routine ? { routine: raw.routine } : {}),
      ...(snapshot ? { snapshot } : {}),
      inherited: {
        entry: item.entry,
        status: item.status as Inherited['status'],
        ...(inheritedAnswer !== undefined ? { answer: inheritedAnswer } : {}),
      },
    };
  });
}

async function resolveForkTarget(
  deps: Pick<ForkDependencies, 'find' | 'ledger' | 'requests' | 'isWorking'>,
  conversationId: string,
  requestId: string,
) {
  const { entry: source, conversation } = await deps.find(conversationId);
  const storedLedger = await deps.ledger(conversation);
  const all = await deps.requests(conversation);
  const index = all.findIndex(request => request.requestId === requestId);
  const cut = all[index];
  const cutRaw = storedLedger.requests.find(item => item.requestId === requestId);
  if (!cut) throw new ModuleError('unknown_request');
  if (all.some(request => request.status === 'pending') || deps.isWorking(conversationId)) {
    throw new ModuleError('conversation_busy');
  }
  return { source, conversation, storedLedger, all, index, cut, cutRaw };
}

export async function assertForkable(
  deps: Pick<ForkDependencies, 'find' | 'ledger' | 'requests' | 'isWorking'>,
  conversationId: string,
  requestId: string,
): Promise<void> {
  await resolveForkTarget(deps, conversationId, requestId);
}

export async function undoneRequestIdsForFork(
  deps: Pick<ForkDependencies, 'find' | 'requests'>,
  conversationId: string,
  requestId: string,
): Promise<string[]> {
  const { conversation } = await deps.find(conversationId);
  const all = await deps.requests(conversation);
  const index = all.findIndex(request => request.requestId === requestId);
  if (index === -1) throw new ModuleError('unknown_request');
  return partitionForkRequests(all, index, false).undone.map(request => request.requestId);
}

export async function forkConversation(
  deps: ForkDependencies,
  conversationId: string,
  requestId: string,
  title: string,
  options: ForkOptions = {},
): Promise<ConversationMetadata> {
  const { ctx, registry, configureOne, publicEntry, changed } = deps;
  const harness = ctx.harness();
  const models = ctx.use('models');

  if (options.forkConversationId) {
    const already = (await registry()).conversations.find(
      item => item.conversationId === options.forkConversationId && !item.parent,
    );
    if (already) {
      if (options.select) {
        await harness.commit(async tx => {
          (await tx.doc(Selection)).conversationId = already.conversationId;
        }, context);
      }
      return publicEntry(already);
    }
  }

  const { source, conversation, storedLedger, all, index, cut, cutRaw } = await resolveForkTarget(
    deps,
    conversationId,
    requestId,
  );

  const inclusive = options.inclusive ?? false;
  const partition = partitionForkRequests(all, index, inclusive);
  const at = await resolveForkCutEntry(conversation, cut.entry, partition, inclusive);
  const kept = collectInheritedRequests(partition.kept, storedLedger, deps.resolveLegacyReport, at);

  const historicalCwd =
    cutRaw?.snapshot && 'projectCwd' in cutRaw.snapshot
      ? (cutRaw.snapshot.projectCwd ?? null)
      : (source.project?.cwd ?? null);
  const forkId = options.forkConversationId ?? randomUUID();
  const entry = {
    ...newEntry(forkId, ctx.now()),
    title: ConversationTitleSchema.parse(title),
    project: historicalCwd ? { cwd: historicalCwd, branch: null } : null,
  };

  const resolvedPreTurnModel = cutRaw?.snapshot?.model
    ? models.modelFor(cutRaw.snapshot.model)
    : models.modelFor(undefined);
  const resolvedPreTurnThinking = models.thinkingFor(resolvedPreTurnModel, cutRaw?.snapshot?.thinkingLevel);

  const init = async (tx: Tx, nativeId: Conversation['id']) => {
    const created = await tx.doc(Admissions, nativeId);
    created.conversationId = entry.conversationId;
    created.requests.push(...kept);
    if (at !== undefined) {
      const evidence = await tx.doc(TurnEvidenceDoc, nativeId);
      const answers = new Map(kept.map(row => [row.requestId, row.inherited?.answer]));
      if (ctx.has('changes')) await ctx.use('changes').trimFork(tx, nativeId, new Set(answers.keys()));
      evidence.turns = evidence.turns.filter(turn => turn.lastAnswerEntryId !== null &&
        turn.lastAnswerEntryId <= at && answers.get(turn.requestId) === turn.lastAnswerEntryId);
      evidence.settlements = evidence.settlements.filter(item => item.answerEntryId <= at);
    }
    const reg = await tx.doc(Registry);
    RegistrySchema.parse(reg);
    reg.conversations.push({ ...entry, nativeId });
    if (options.select) {
      (await tx.doc(Selection)).conversationId = entry.conversationId;
    }
    if (at === undefined) {
      await configure(tx, nativeId, {
        ...(entry.project ? { cwd: entry.project.cwd } : {}),
        ...(resolvedPreTurnModel
          ? { model: resolvedPreTurnModel, thinkingLevel: resolvedPreTurnThinking as ModelThinkingLevel }
          : {}),
      });
    } else if (historicalCwd !== (source.project?.cwd ?? null)) {
      await configure(tx, nativeId, { cwd: historicalCwd });
    }
    await sanitizeRetiredPlanInTx(ctx, tx, nativeId, { isChild: false, isPulse: false });
  };

  const created =
    at === undefined
      ? await harness.createConversation({ ownership: { kind: 'ownerless' }, init }, context)
      : await conversation.fork(at, { ownership: { kind: 'ownerless' }, init }, context);
  await configureOne(created);
  changed(entry.conversationId);
  return ConversationMetadataSchema.parse(entry);
}
