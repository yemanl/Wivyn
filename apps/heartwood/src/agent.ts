import { createModels } from '@earendil-works/pi-ai';
import { AgentDoc, configure, createRegistry, defineDoc, Harness, LiveDoc } from '@earendil-works/pi-durable';
import type { ConversationId, EntryRecord, LiveState } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { mkdir, rmdir, unlink, writeFile, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { AdmissionSchema, ComposerValueSchema, ConversationIdSchema, ConversationListSchema, ConversationMetadataSchema, ConversationTitleSchema, ConversationUpdateSchema, SnapshotSchema, SubmissionSchema, TurnCancelInputSchema, AskAnswerInputSchema, VineError } from '@wivyn/accord';
import type { ConversationUpdate, Submission, TranscriptPage, TurnCancelOutcome } from '@wivyn/accord';
import { compactionSettingsFor, contextUsage } from './composer.js';
import { createConversationPins } from './conversation-pins.js';
import { createTitleInference, DEFAULT_TITLE } from './conversation-title.js';
import { projectTranscript, transcriptPage, turnStatus } from './transcript.js';
import { attachActivity } from './activity/stream.js';
import { providerFromEnvironment, type ProviderConfiguration } from './provider.js';
import { createAsk } from './core/ask.js';
import { createFileSkills } from './core/file-skills.js';
import { createMienExtension, prepareHome, wivynHome } from './core/mien.js';
import { openModelSettings } from './core/model-settings.js';
import { openPlugins } from './core/plugins.js';
import { projectBranch, projectDirectory } from './core/project.js';
import { tendrilEnv, tendrilExtension } from './core/tendril.js';
import { createTurnChanges, TurnChangesDoc } from './core/turn-changes.js';
import { openVines, vineAuthoring } from './core/vines.js';

const context = BACKGROUND_CONTEXT;
const LedgerSchema = z.strictObject({ conversationId: SubmissionSchema.shape.conversationId, requests: z.array(z.strictObject({ requestId: SubmissionSchema.shape.requestId, message: SubmissionSchema.shape.message })) });
const Admissions = defineDoc<{ conversationId: string; requests: { requestId: string; message: string }[] }>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
  kind: 'wivyn.admissions', version: 1, scope: 'conversation', history: 'latest', fork: 'initial',
  initial: () => ({ conversationId: randomUUID(), requests: [] }),
});
const RegistrySchema = z.strictObject({ conversations: z.array(ConversationMetadataSchema.extend({ nativeId: z.number().int().nonnegative() })).min(1) }).superRefine((value, ctx) => {
  for (const key of ['conversationId', 'nativeId'] as const) if (new Set(value.conversations.map(item => item[key])).size !== value.conversations.length) ctx.addIssue({ code: 'custom', message: 'Duplicate conversation identity' });
});
const Conversations = defineDoc<{ conversations: { conversationId: string; nativeId: number; title: string; createdAt: string; updatedAt: string; archived: boolean; project?: { cwd: string; branch: string | null } | null }[] }>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
  kind: 'wivyn.conversations', version: 1, scope: 'session', initial: () => ({ conversations: [] }),
});
/** The conversation the owner last selected; a window opens on it. */
const Selection = defineDoc<{ conversationId: string | null }>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
  kind: 'wivyn.selection', version: 1, scope: 'session', initial: () => ({ conversationId: null }),
});
function metadata(conversationId: string) {
  const now = new Date().toISOString();
  return { conversationId, title: DEFAULT_TITLE, createdAt: now, updatedAt: now, archived: false, project: null };
}

export async function openAgent({ dataDirectory = resolve('data'), home = wivynHome(), provider = providerFromEnvironment(), autoTitle = false, onChanged = () => {} }: {
  dataDirectory?: string; home?: string; provider?: ProviderConfiguration;
  /** Name a new conversation from its first message with one extra model call (WIVYN-51). The desktop turns it on. */
  autoTitle?: boolean;
  /** A conversation's list entry changed: created, renamed, archived, moved, a new turn or a new title. */
  onChanged?: (conversationId: string) => void;
} = {}) {
  await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
  const lock = resolve(dataDirectory, 'engine.lock');
  await mkdir(lock, { mode: 0o700 }).catch(() => { throw new Error('Engine data directory is already locked. See README ownership recovery instructions.'); });
  let release = async () => { await rmdir(lock); };
  let opened: Awaited<ReturnType<typeof Harness.open>> | undefined;
  let plugins: Awaited<ReturnType<typeof openPlugins>> | undefined;
  let vines: Awaited<ReturnType<typeof openVines>> | undefined;
  try {
    await writeFile(resolve(lock, 'owner'), `${process.pid}\n`, { mode: 0o600 });
    release = async () => { await unlink(resolve(lock, 'owner')); await rmdir(lock); };
    await prepareHome(home);
    const modelSettings = await openModelSettings(home);
    provider = modelSettings.provider() ?? provider;
    const liveModels = createModels();
    for (const item of provider.models.getProviders()) liveModels.setProvider(item);
    const fileSkills = await createFileSkills(home);
    const activePlugins = await openPlugins(home, { connect: true });
    plugins = activePlugins;
    const contextExtension = createMienExtension(home);
    let closing: Promise<void> | undefined;
    let conversationMutationQueue = Promise.resolve();
    function serializeConversationMutation<T>(operation: () => Promise<T>): Promise<T> {
      const task = conversationMutationQueue.then(operation);
      conversationMutationQueue = task.then(() => {}, () => {});
      return task;
    }
    let titleInference = autoTitle ? createTitleInference(provider) : undefined;
    const naming = new Set<AbortController>();
    /** Best effort and off the admission path: a failed or late name leaves the default, and an owner's rename always wins. */
    function nameConversation(conversationId: string, message: string) {
      const infer = titleInference;
      if (!infer || closing) return;
      const controller = new AbortController();
      naming.add(controller);
      void infer(message, controller.signal).then(title => title === undefined ? undefined : serializeConversationMutation(() => {
        if (closing || controller.signal.aborted) return Promise.resolve();
        return harness.commit(async tx => {
          const registry = await tx.doc(Conversations);
          RegistrySchema.parse(registry);
          const entry = registry.conversations.find(item => item.conversationId === conversationId);
          if (entry?.title === DEFAULT_TITLE) entry.title = ConversationTitleSchema.parse(title);
        }, context).then(() => onChanged(conversationId));
      })).catch(() => {}).finally(() => naming.delete(controller));
    }
    const extensions = [activePlugins.extension, fileSkills.extension, vineAuthoring(home)];
    const registry = createRegistry();
    registry.install(contextExtension);
    registry.install(tendrilExtension);
    const ask = createAsk();
    registry.install(ask.extension);
    for (const extension of extensions) registry.install(extension);
    const harness = await Harness.open(await openNodeSqliteStorage(resolve(dataDirectory, 'rings.sqlite')), {
      models: liveModels, registry, env: tendrilEnv,
      settings: () => ({ compaction: compactionSettingsFor(liveModels, provider.compaction) }),
      onReport: () => {},
    }, context);
    opened = harness;
    let readiness = provider.readiness;
    harness.subscribeClose(() => { readiness = 'unavailable'; });
    const root = await harness.root(context);
    const previousRegistry = await harness.snapshot(Conversations, context);
    await root.commit(async tx => {
      const ledger = LedgerSchema.parse(await tx.doc(Admissions, root.id));
      const index = await tx.doc(Conversations);
      // Bootstrap only the absent registry; an existing invalid index must never be replaced.
      if (previousRegistry === undefined) index.conversations.push({ ...metadata(ledger.conversationId), nativeId: root.id });
      const parsed = RegistrySchema.parse(index);
      if (parsed.conversations[0]?.nativeId !== root.id || parsed.conversations[0].conversationId !== ledger.conversationId) throw new Error('Invalid root mapping.');
    }, context);
    const index = async () => RegistrySchema.parse(await harness.snapshot(Conversations, context));
    const pins = createConversationPins(harness, async tx =>
      (tx ? RegistrySchema.parse(await tx.doc(Conversations)) : await index()).conversations.map(entry => entry.conversationId));
    const lookup = async (id: string) => {
      const entry = (await index()).conversations.find(item => item.conversationId === id);
      if (!entry) throw new VineError('unknown_conversation');
      const conversation = await harness.conversation(entry.nativeId as typeof root.id, context);
      if (!conversation) throw new Error('Missing native conversation.');
      return { entry, conversation };
    };
    const ledger = async (conversation: typeof root) => {
      const stored = await harness.snapshot(Admissions, conversation.id, context);
      if (stored === undefined) throw new Error('Missing admission ledger.');
      return LedgerSchema.parse(stored);
    };
    let chatStream: string | undefined;
    const attachments = new Map<string, Awaited<ReturnType<typeof attachActivity>>>();
    let activityQueue: Promise<unknown> = Promise.resolve();
    /** One window shows one conversation: attaching replaces the previous stream, so attach and detach take turns. */
    function serializeActivity<T>(operation: () => Promise<T>): Promise<T> {
      const task = activityQueue.then(operation);
      activityQueue = task.catch(() => {});
      return task;
    }

    // Context renders first; computer, ask and the other extensions follow in install order.
    const changes = createTurnChanges(harness, async id => {
      const entry = (await index()).conversations.find(item => item.nativeId === id);
      if (!entry) return undefined;
      const live = await harness.snapshot(LiveDoc, id, context);
      const input = live?.run?.inputs[0];
      if (input === undefined) return undefined;
      const submission = await harness.commit(async tx => {
        for (const request of (await tx.doc(Admissions, id)).requests) {
          const record = await tx.submissionByRequest(id, request.requestId);
          if (record?.id === input) return record;
        }
        return undefined;
      }, context);
      return submission?.requestId ? { cwd: entry.project?.cwd ?? null, requestId: submission.requestId } : undefined;
    });
    registry.install(changes.extension);
    const core = [contextExtension, tendrilExtension, ask.extension, changes.extension];
    let agentConfiguration = provider.model === undefined ? undefined : { model: provider.model, tools: [...core, ...extensions].flatMap(item => item.tools ?? []), extensions: [...core, ...extensions] };
    async function configureAgents() {
      const selected = [...core, ...extensions, ...vines?.extensions() ?? []];
      agentConfiguration = provider.model ? { model: provider.model, tools: selected.flatMap(item => item.tools ?? []), extensions: selected } : undefined;
      if (agentConfiguration) for (const entry of (await index()).conversations) {
        const { conversation } = await lookup(entry.conversationId);
        const saved = await harness.snapshot(AgentDoc, conversation.id, context);
        const { model, ...configuration } = agentConfiguration;
        const keepModel = saved?.model && liveModels.getModel(saved.model.provider, saved.model.modelId);
        await conversation.configure(keepModel ? configuration : { ...configuration, model }, context);
      }
    }
    vines = await openVines(home, registry, configureAgents);
    await configureAgents();
    // Configure every handle before the first submit enables scheduling across the session.
    const handles: (typeof root)[] = [];
    for (const entry of (await index()).conversations) {
      const { conversation } = await lookup(entry.conversationId);
      if ((await ledger(conversation)).conversationId !== entry.conversationId) throw new Error('Invalid ledger mapping.');
      handles.push(conversation);
    }
    for (const conversation of handles) await changes.reconcile(conversation.id);
    const changesTimer = setInterval(() => {
      if (!closing) void index().then(async registry => {
        for (const entry of registry.conversations) await changes.reconcile(entry.nativeId as ConversationId);
      }).catch(() => {});
    }, 100);
    changesTimer.unref();
    if (readiness === 'ready') {
      for (const conversation of handles) for (const request of (await ledger(conversation)).requests) {
        await conversation.submit({ type: 'input', content: request.message, requestId: request.requestId }, context);
      }
      harness.resume();
    }
    let creationQueue = Promise.resolve();
    const settingsSnapshot = () => ({ model: modelSettings.status(), modelSource: modelSettings.source() });
    async function composerSnapshot(id: string) {
      if (closing) throw new VineError('runtime_unavailable');
      const { conversation } = await lookup(ConversationIdSchema.parse(id));
      const agent = await conversation.agent(context);
      const model = agent.model && liveModels.getModel(agent.model.provider, agent.model.modelId);
      const live = await harness.snapshot(LiveDoc, conversation.id, context);
      return ComposerValueSchema.parse({ conversationId: id,
        models: liveModels.getModels().map(item => ({
          id: item.id,
          label: item.name,
          provider: item.provider,
          providerName: liveModels.getProvider(item.provider)?.name ?? item.provider,
          contextWindow: item.contextWindow,
        })),
        current: agent.model?.modelId ?? null,
        currentProvider: agent.model?.provider ?? null,
        context: model ? contextUsage(await conversation.context(context), model.contextWindow, Boolean(live?.compactions?.length), provider.compaction) : null });
    }
    return {
      composer: {
        get: composerSnapshot,
        async model(id: string, modelId: string, providerId?: string) {
          if (closing) throw new VineError('runtime_unavailable');
          const { conversation } = await lookup(ConversationIdSchema.parse(id));
          const model = providerId ? liveModels.getModel(providerId, modelId) : liveModels.getModels().find(item => item.id === modelId);
          if (!model) throw new VineError('unknown_model');
          await conversation.configure({ model: { provider: model.provider, modelId: model.id } }, context);
          return composerSnapshot(id);
        },
      },
      settings: {
        get: settingsSnapshot,
        probe: modelSettings.probe,
        async model(input: import('@wivyn/accord').ModelInput) {
          const next = await modelSettings.save(input);
          liveModels.clearProviders();
          for (const item of next.models.getProviders()) liveModels.setProvider(item);
          provider.models = next.models;
          provider.model = next.model;
          provider.compaction = next.compaction;
          provider.readiness = next.readiness;
          readiness = next.readiness;
          if (autoTitle) titleInference = createTitleInference(provider);
          await configureAgents();
          return settingsSnapshot();
        },
      },
      skills: { list: () => fileSkills.list(), read: (name: string) => fileSkills.read(name) },
      mcpServers: () => activePlugins.list(),
      vines: () => vines?.list() ?? [],
      pins: {
        async read() {
          if (closing) throw new VineError('runtime_unavailable');
          return pins.read();
        },
        async set(input: import('@wivyn/accord').ConversationPinSet) {
          if (closing) throw new VineError('runtime_unavailable');
          return pins.set(input);
        },
        async reorder(input: import('@wivyn/accord').ConversationPinsReorder) {
          if (closing) throw new VineError('runtime_unavailable');
          return pins.reorder(input);
        },
      },
      activity: {
        attach: (conversationId: string) => serializeActivity(async () => {
          const { conversation } = await lookup(ConversationIdSchema.parse(conversationId));
          if (chatStream) { await attachments.get(chatStream)?.close(); attachments.delete(chatStream); }
          const attachment = await attachActivity({ conversation, conversationId,
            recentRequestIds: async () => (await ledger(conversation)).requests.map(r => r.requestId),
            secrets: [await realpath(dataDirectory), process.env.WIVYN_MODEL_API_KEY ?? '', process.env.WIVYN_WEB_API_KEY ?? ''],
          }, context);
          attachments.set(attachment.streamId, attachment); chatStream = attachment.streamId;
          return { streamId: attachment.streamId };
        }),
        async poll(streamId: string) { const attachment = attachments.get(z.uuid().parse(streamId)); if (!attachment) throw new VineError('unknown_stream'); return attachment.poll(); },
        detach: (streamId: string) => serializeActivity(async () => { const attachment = attachments.get(z.uuid().parse(streamId)); attachments.delete(streamId); await attachment?.close(); return null; }),
      },
      readiness: () => readiness,
      async listConversations() {
        const { conversations } = await index();
        const selected = (await harness.snapshot(Selection, context))?.conversationId;
        return ConversationListSchema.parse({
          conversations: await Promise.all(conversations.map(async ({ nativeId: _nativeId, ...entry }) => ({ ...entry, project: entry.project ? { cwd: entry.project.cwd, branch: await projectBranch(entry.project.cwd) } : null }))),
          selectedConversationId: conversations.some(entry => entry.conversationId === selected) ? selected : null,
        });
      },
      async selectConversation(conversationId: string) {
        if (closing) throw new VineError('runtime_unavailable');
        await lookup(ConversationIdSchema.parse(conversationId));
        await harness.commit(async tx => { (await tx.doc(Selection)).conversationId = conversationId; }, context);
      },
      async createConversation(conversationId: string = randomUUID()) {
        const id = ConversationIdSchema.parse(conversationId);
        const task = creationQueue.then(async () => {
          if (closing) throw new VineError('runtime_unavailable');
          const existing = (await index()).conversations.find(item => item.conversationId === id);
          if (existing) { const { nativeId: _nativeId, ...entry } = existing; return entry; }
          const entry = metadata(id);
          await harness.createConversation({ ownership: { kind: 'ownerless' }, ...(agentConfiguration ? { agent: agentConfiguration } : {}), init: async (tx, nativeId) => {
            const ledger = await tx.doc(Admissions, nativeId);
            ledger.conversationId = entry.conversationId;
            const registry = await tx.doc(Conversations);
            RegistrySchema.parse(registry);
            registry.conversations.push({ ...entry, nativeId });
          } }, context);
          onChanged(id);
          return ConversationMetadataSchema.parse(entry);
        });
        creationQueue = task.then(() => {}, () => {});
        return task;
      },
      async updateConversation(input: ConversationUpdate) {
        return serializeConversationMutation(async () => {
          if (closing) throw new VineError('runtime_unavailable');
          const update = ConversationUpdateSchema.parse(input);
          const { conversation } = await lookup(update.conversationId);
          const cwd = update.action === 'project' && update.cwd !== null ? await projectDirectory(update.cwd) : null;
          return harness.commit(async tx => {
            const registry = await tx.doc(Conversations);
            RegistrySchema.parse(registry);
            const entry = registry.conversations.find(item => item.conversationId === update.conversationId)!;
            if (update.action === 'rename') entry.title = ConversationTitleSchema.parse(update.title);
            else if (update.action === 'archive') entry.archived = update.archived;
            else {
              const admissions = LedgerSchema.parse(await tx.doc(Admissions, conversation.id));
              for (const request of admissions.requests) {
                if (turnStatus(await tx.submissionByRequest(conversation.id, request.requestId)) === 'pending') throw new VineError('conversation_busy');
              }
              entry.project = cwd ? { cwd, branch: null } : null;
              await configure(tx, conversation.id, { cwd });
            }
            entry.updatedAt = new Date().toISOString();
            const { nativeId: _nativeId, ...publicEntry } = entry;
            return ConversationMetadataSchema.parse(publicEntry);
          }, context).then(entry => { onChanged(entry.conversationId); return entry; });
        });
      },
      /** Transcript v2: the full turn ledger and one page of the conversation's Rings, read from fork-aware history. */
      async snapshot(conversationId?: string, page?: TranscriptPage) {
        const { conversation } = await lookup(conversationId ?? (await ledger(root)).conversationId);
        await changes.reconcile(conversation.id);
        const deltas = await harness.snapshot(TurnChangesDoc, conversation.id, context);
        const stored = await ledger(conversation);
        const records = await conversation.commit(async tx => Promise.all(stored.requests.map(request => tx.submissionByRequest(conversation.id, request.requestId))), context);
        const entries: EntryRecord[] = [];
        let cursor: Parameters<typeof conversation.entries>[2];
        do {
          const read = await conversation.entries({ order: 'ascending' }, 500, cursor, context);
          entries.push(...read.items);
          cursor = read.next;
        } while (cursor);
        const state = await conversation.viewState(context);
        let live: LiveState;
        try { live = structuredClone((state.value.docs['pi.live'] ?? {}) as LiveState); } finally { state.dispose(); }
        const { turns, items } = projectTranscript({ entries, live, ledger: stored.requests, records, deltas: deltas?.turns.flatMap(turn => turn.delta ? [{ requestId: turn.requestId, ...turn.delta }] : []) ?? [] });
        const pending = turns.some(turn => turn.status === 'pending');
        return SnapshotSchema.parse({ schemaVersion: 2, conversationId: stored.conversationId, turns, ...transcriptPage(items, page),
          progress: { durable: false, observedAt: new Date().toISOString(), agent: readiness,
            state: readiness === 'unavailable' ? 'unavailable' : pending ? readiness === 'ready' ? 'working' : 'awaiting_configuration' : 'idle' } });
      },
      /** Cancel the conversation's outstanding generation (live turn and queued inputs). Saved messages stay; repeated calls are safe. */
      async cancelTurn(input: { conversationId: string; requestId: string }): Promise<{ requestId: string; outcome: TurnCancelOutcome }> {
        const parsed = TurnCancelInputSchema.parse(input);
        if (closing || readiness !== 'ready') throw new VineError(readiness === 'unavailable' ? 'runtime_unavailable' : 'agent_not_configured');
        const { conversation } = await lookup(parsed.conversationId);
        if (!(await ledger(conversation)).requests.some(request => request.requestId === parsed.requestId)) throw new VineError('unknown_request');
        const record = await conversation.commit(async tx => tx.submissionByRequest(conversation.id, parsed.requestId), context);
        if (turnStatus(record) === 'pending') await conversation.abort(context);
        return { requestId: parsed.requestId, outcome: { status: turnStatus(await conversation.commit(async tx => tx.submissionByRequest(conversation.id, parsed.requestId), context)) } };
      },
      /** Answer an open `ask_owner` call; the answer is saved before the waiting turn continues. Repeating it is safe. */
      async answerAsk(input: { conversationId: string; callId: string; answer: string }) {
        const parsed = AskAnswerInputSchema.parse(input);
        if (closing) throw new VineError('runtime_unavailable');
        const { conversation } = await lookup(parsed.conversationId);
        const wake = await conversation.commit(tx => ask.answer(tx, conversation.id, parsed.callId, parsed.answer), context);
        wake();
        return { callId: parsed.callId, answer: parsed.answer };
      },
      async submit(input: Submission) {
        const admit = async () => {
          if (closing || readiness !== 'ready') throw new VineError(readiness === 'unavailable' ? 'runtime_unavailable' : 'agent_not_configured');
          input = SubmissionSchema.parse(input);
          const { conversation } = await lookup(input.conversationId);
          let first = false;
          await conversation.commit(async tx => {
            const doc = await tx.doc(Admissions, conversation.id);
            LedgerSchema.parse(doc);
            const registry = await tx.doc(Conversations);
            RegistrySchema.parse(registry);
            const entry = registry.conversations.find(item => item.conversationId === input.conversationId)!;
            const existing = doc.requests.find(request => request.requestId === input.requestId);
            if (existing && existing.message !== input.message) throw new VineError('request_id_conflict');
            if (!existing) {
              if (entry.archived) throw new VineError('conversation_archived');
              first = doc.requests.length === 0 && entry.title === DEFAULT_TITLE;
              doc.requests.push({ requestId: input.requestId, message: input.message });
              entry.updatedAt = new Date().toISOString();
            }
          }, context);
          await conversation.submit({ type: 'input', content: input.message, requestId: input.requestId }, context);
          onChanged(input.conversationId);
          if (first) nameConversation(input.conversationId, input.message);
          return AdmissionSchema.parse({ schemaVersion: 1, conversationId: input.conversationId, requestId: input.requestId, durable: true });
        };
        return serializeConversationMutation(admit);
      },
      async close() {
        closing ??= (async () => { for (const controller of naming) controller.abort(); clearInterval(changesTimer); await changes.drain(); await vines?.close(); await activePlugins.close(); for (const attachment of attachments.values()) await attachment.close(); attachments.clear(); await conversationMutationQueue; await pins.drain(); await harness.close(context); await release(); })();
        await closing;
      },
    };
  } catch (error) {
    try { await vines?.close(); await plugins?.close(); } finally { await opened?.close(context); }
    await release();
    throw error;
  }
}
export type Agent = Awaited<ReturnType<typeof openAgent>>;
