import type { ModelThinkingLevel } from '@earendil-works/pi-ai';
import { AgentDoc, type Conversation, type Tx } from '@earendil-works/pi-durable';
import { type ThinkingLevel, ThinkingLevelSchema } from '@wivyn/protocol';
import { BACKGROUND_CONTEXT as context, type ModuleContext } from '../../runtime/module.js';
import type { waitingImages } from './input.js';
import {
  Admissions,
  type Entry,
  type Ledger,
  LedgerSchema,
  newEntry,
  Registry,
  RegistrySchema,
  ROUTINE_TRIGGER_ENTRY_KIND,
} from './registry.js';
import { migrateRetiredPlanConversations } from './retired-plan-migration.js';
import { buildMessageContent, drainBeforeOwnerInput, isRequestSubmitted } from './submit.js';

export type LifecycleDependencies = {
  ctx: ModuleContext;
  registry: () => Promise<{ conversations: Entry[] }>;
  roots: () => Promise<Entry[]>;
  owned: () => Promise<Entry[]>;
  find: (conversationId: string, children?: boolean) => Promise<{ entry: Entry; conversation: Conversation }>;
  ledger: (conversation: Conversation) => Promise<Ledger>;
  rootOf: (native: Conversation['id']) => Promise<string | undefined>;
  waiting: ReturnType<typeof waitingImages>;
  isStopped: () => boolean;
};

export async function abortConversationWork(
  { ctx, registry }: LifecycleDependencies,
  conversationId: string,
  conversation: Conversation,
): Promise<void> {
  // Foreground children are Pi conversations. Background children need the task ledger's
  // interruption protocol so pending submissions, processes and capacity settle together.
  const foreground = (await registry()).conversations.filter(
    entry => entry.parent === conversationId && !entry.backgroundTaskId,
  );
  await Promise.all([
    conversation.abort(context),
    ...foreground.map(async entry => {
      const child = await ctx.harness().conversation(entry.nativeId as Conversation['id'], context).catch(() => undefined);
      await child?.abort(context).catch(() => {});
    }),
  ]);
  if (ctx.has('processes')) await ctx.use('processes').killTerminals(conversationId);
  if (ctx.has('task')) await ctx.use('task').interruptActive(conversationId);
}

/**
 * One-time storage migration (H1) converting pre-M11 `Admissions` report kind values
 * (`explore` -> `explorer`, `general` -> `worker`) before any `LedgerSchema.parse()` runs.
 * Preserves request IDs, task IDs, timestamps, statuses, and all other metadata.
 */
export async function migrateLegacyAdmissions(ctx: ModuleContext): Promise<void> {
  const harness = ctx.harness();
  const root = await harness.root(context);
  const regSnap = await harness.snapshot(Registry, context);
  const nativeIds = new Set<Conversation['id']>([root.id]);
  for (const entry of regSnap?.conversations ?? []) {
    nativeIds.add(entry.nativeId as Conversation['id']);
  }

  for (const nativeId of nativeIds) {
    const snap = await harness.snapshot(Admissions, nativeId, context);
    if (!snap?.requests?.length) continue;
    const needsMigration = snap.requests.some(req => {
      const rawKind = (req.report as { kind?: string } | undefined)?.kind;
      return rawKind === 'explore' || rawKind === 'general';
    });
    if (!needsMigration) continue;

    const conv = await harness.conversation(nativeId, context);
    if (!conv) continue;
    await conv.commit(async tx => {
      const doc = await tx.doc(Admissions, nativeId);
      for (const req of doc.requests) {
        const report = req.report as { kind?: string } | undefined;
        if (!report) continue;
        if (report.kind === 'explore') {
          report.kind = 'explorer';
        } else if (report.kind === 'general') {
          report.kind = 'worker';
        }
      }
    }, context);
  }
}

/** The root conversation is registered on first start; an existing but invalid registry is never replaced. */
export async function bootstrapRegistry(ctx: ModuleContext): Promise<void> {
  await migrateLegacyAdmissions(ctx);
  const harness = ctx.harness();
  const root = await harness.root(context);
  const previous = await harness.snapshot(Registry, context);
  await root.commit(async tx => {
    const rootLedger = LedgerSchema.parse(await tx.doc(Admissions, root.id));
    const index = await tx.doc(Registry);
    if (previous === undefined) {
      index.conversations.push({ ...newEntry(rootLedger.conversationId, ctx.now()), nativeId: root.id });
    }
    const parsed = RegistrySchema.parse(index);
    if (
      parsed.conversations[0]?.nativeId !== root.id ||
      parsed.conversations[0].conversationId !== rootLedger.conversationId
    ) {
      throw new Error('invalid_root_mapping');
    }
  }, context);
}

export async function configureExplorationTools(tx: Tx, id: Conversation['id']) {
  const agent = await tx.doc(AgentDoc, id);
  const selection = agent.modelTools;
  const add = 'exploration_defer';
  const remove = 'routine_report_silent';
  const include = (names: string[]) => [...new Set([...names.filter(name => name !== remove), add])];
  if (Array.isArray(selection)) {
    agent.modelTools = include(selection);
  } else {
    agent.modelTools = {
      add: include(selection?.add ?? []),
      remove: [...new Set([...(selection?.remove ?? []).filter(name => name !== add), remove])],
    };
  }
}

export async function configureConversation(
  ctx: ModuleContext,
  conversation: Conversation,
  previousThinking?: ReadonlyMap<string, ThinkingLevel>,
): Promise<void> {
  const models = ctx.use('models');
  const agent = await ctx.harness().snapshot(AgentDoc, conversation.id, context);
  const model = models.modelFor(agent?.model);
  const switchedModel = Boolean(
    model && (model.provider !== agent?.model?.provider || model.modelId !== agent?.model?.modelId),
  );
  const parsedThinking = ThinkingLevelSchema.safeParse(agent?.thinkingLevel);
  const savedThinking = parsedThinking.success ? parsedThinking.data : undefined;
  const previousDefault = agent?.model
    ? previousThinking?.get(`${agent.model.provider}/${agent.model.modelId}`)
    : undefined;
  const followsDefault =
    switchedModel ||
    savedThinking === undefined ||
    (previousDefault !== undefined && savedThinking === previousDefault);
  const thinkingLevel = models.thinkingFor(model, followsDefault ? undefined : savedThinking) as ModelThinkingLevel;
  const change = {
    ...(agent?.extensions ? { extensions: null } : {}),
    ...(agent?.tools ? { tools: null } : {}),
    ...(switchedModel && model ? { model } : {}),
    ...(model && thinkingLevel !== agent?.thinkingLevel ? { thinkingLevel } : {}),
  };
  if (Object.keys(change).length) await conversation.configure(change, context);
}

export async function configureAllConversations(
  deps: Pick<LifecycleDependencies, 'ctx' | 'roots' | 'find' | 'ledger'>,
  previousThinking?: ReadonlyMap<string, ThinkingLevel>,
): Promise<void> {
  for (const entry of await deps.roots()) {
    const { conversation } = await deps.find(entry.conversationId);
    if ((await deps.ledger(conversation)).conversationId !== entry.conversationId) {
      throw new Error('invalid_ledger_mapping');
    }
    await configureConversation(deps.ctx, conversation, previousThinking);
    if (entry.origin === 'pulse') {
      await conversation.commit(tx => configureExplorationTools(tx, conversation.id), context);
    }
  }
  await migrateRetiredPlanConversations(deps.ctx);
}

export async function recoverPendingAdmissions(deps: LifecycleDependencies): Promise<boolean> {
  const { ctx, registry, roots, owned, find, ledger, rootOf, waiting, isStopped } = deps;
  await migrateRetiredPlanConversations(ctx);
  for (const prepare of ctx.contributions('conversations.recovery')) await prepare();
  if (isStopped() || ctx.use('models').readiness() !== 'ready') return false;

  const kept = await waiting.ids();
  for (const entry of await owned()) {
    const { conversation } = await find(entry.conversationId);
    for (const request of (await ledger(conversation)).requests) {
      if (
        request.inherited ||
        request.origin === 'backgroundTask' ||
        (await isRequestSubmitted(conversation, request.requestId))
      ) {
        continue;
      }
      if (request.origin === 'routine') {
        if (
          ctx.has('automations') &&
          ctx.use('automations').isRetiredRoutineAdmission({
            conversationId: entry.conversationId,
            requestId: request.requestId,
            runId: request.routine?.runId,
            message: request.message,
          })
        ) {
          await conversation.commit(async tx => {
            const doc = await tx.doc(Admissions, conversation.id);
            doc.requests = doc.requests.filter(item => item.requestId !== request.requestId);
          }, context);
          continue;
        }
        await conversation.submit(
          {
            type: 'input',
            content: request.message,
            requestId: request.requestId,
            ...(request.mode ? { whenBusy: request.mode } : {}),
            ...(request.routine
              ? {
                  entry: {
                    kind: ROUTINE_TRIGGER_ENTRY_KIND,
                    data: {
                      automationId: request.routine.automationId,
                      runId: request.routine.runId,
                      name: request.routine.name,
                    },
                  },
                }
              : {}),
          },
          context,
        );
        continue;
      }
      const images = await waiting.read(request.requestId);
      await drainBeforeOwnerInput(ctx, entry, conversation);
      await conversation.submit(
        {
          type: 'input',
          content: await buildMessageContent(
            ctx,
            entry,
            request.requestId,
            request.message,
            images,
            request.files ?? [],
          ),
          requestId: request.requestId,
          ...(request.mode ? { whenBusy: request.mode } : {}),
        },
        context,
      );
    }
  }

  for (const childEntry of (await registry()).conversations.filter(
    item => Boolean(item.parent) && !item.backgroundTaskId,
  )) {
    const root = await rootOf(childEntry.nativeId as Conversation['id']);
    if ((await roots()).find(entry => entry.conversationId === root)?.origin === 'pulse') continue;
    const childFound = await find(childEntry.conversationId, true).catch(() => undefined);
    if (!childFound) continue;
    for (const request of (await ledger(childFound.conversation)).requests) {
      if (request.inherited || (await isRequestSubmitted(childFound.conversation, request.requestId))) {
        continue;
      }
      await childFound.conversation.submit(
        { type: 'input', content: request.message, requestId: request.requestId },
        context,
      );
    }
  }

  await Promise.all(kept.map(waiting.drop));
  ctx.harness().resume();
  return true;
}
