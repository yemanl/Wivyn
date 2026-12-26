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
import type { Request } from './transcript.js';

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
  changed: (conversationId: string) => void;
};

async function resolveForkCutEntry(
  conversation: Conversation,
  all: readonly Request[],
  cutIndex: number,
  cutEntry: EntryId | undefined,
  inclusive: boolean,
): Promise<EntryId | undefined> {
  if (!inclusive && cutEntry !== undefined) {
    // The last entry before the message; a fork includes the entry it is made at.
    return (await conversation.entries({ maxEntryId: (cutEntry - 1) as EntryId }, 1, undefined, context))
      .items[0]?.id;
  }
  // An unplaced request (stopped steer/follow-up) owns no history: if no earlier request reached history either,
  // cutting at it yields an empty conversation instead of grabbing unrelated trailing entries.
  if (cutEntry === undefined && !all.slice(0, cutIndex).some(item => item.entry !== undefined)) {
    return undefined;
  }
  const nextPlaced = all.slice(cutIndex + 1).find(item => item.entry !== undefined);
  if (nextPlaced && nextPlaced.entry !== undefined) {
    return (
      await conversation.entries({ maxEntryId: (nextPlaced.entry - 1) as EntryId }, 1, undefined, context)
    ).items[0]?.id;
  }
  return (await conversation.entries({}, 1, undefined, context)).items[0]?.id;
}

function collectInheritedRequests(all: readonly Request[], storedLedger: Ledger, endExclusive: number) {
  // Requests that never reached the history (stopped while queued) have nothing to carry over.
  return all.slice(0, endExclusive).flatMap(item => {
    if (item.entry === undefined) return [];
    const raw = storedLedger.requests.find(r => r.requestId === item.requestId);
    const snapshot: AdmittedSnapshot | undefined = raw?.snapshot
      ? {
          ...(raw.snapshot.projectCwd !== undefined ? { projectCwd: raw.snapshot.projectCwd } : {}),
          ...(raw.snapshot.model ? { model: raw.snapshot.model } : {}),
          ...(raw.snapshot.thinkingLevel ? { thinkingLevel: raw.snapshot.thinkingLevel } : {}),
        }
      : undefined;
    return [
      {
        requestId: item.requestId,
        message: item.message,
        ...(item.images ? { images: item.images } : {}),
        ...(item.files?.length ? { files: item.files } : {}),
        ...(raw?.origin ? { origin: raw.origin } : {}),
        ...(snapshot ? { snapshot } : {}),
        inherited: { entry: item.entry, status: item.status as Inherited['status'] },
      },
    ];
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
  const at = await resolveForkCutEntry(conversation, all, index, cut.entry, inclusive);
  const kept = collectInheritedRequests(all, storedLedger, inclusive ? index + 1 : index);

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
  };

  const created =
    at === undefined
      ? await harness.createConversation({ ownership: { kind: 'ownerless' }, init }, context)
      : await conversation.fork(at, { ownership: { kind: 'ownerless' }, init }, context);
  await configureOne(created);
  changed(entry.conversationId);
  return ConversationMetadataSchema.parse(entry);
}
