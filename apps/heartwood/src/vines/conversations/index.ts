import { AgentDoc, configure, type Conversation, type EntryId, type EntryRecord, type LiveState, type Tx } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { AdmissionSchema, ConversationListSchema, ConversationMetadataSchema, ConversationTitleSchema, conversations, serve, SnapshotSchema, VineError, type ConversationMetadata, type ConversationUpdate, type Submission, type TranscriptPage } from '@wivyn/accord';
import { defineVine } from '@wivyn/vine';
import type { ChangesApi } from '../changes/index.js';
import type { ModelsApi } from '../models/index.js';
import { projectBranch, projectDirectory } from './project.js';
import { Admissions, DEFAULT_TITLE, LedgerSchema, newEntry, Registry, RegistrySchema, Selection, type Entry } from './registry.js';
import { messagesOf, projectTranscript, transcriptPage, turnStatus, type ConversationMessage } from './transcript.js';

export type { ConversationMessage } from './transcript.js';

/** What other Vines get from `use('conversations')`. */
export type ConversationsApi = {
  /** The Pi Durable conversation behind a public ID; `unknown_conversation` otherwise. */
  resolve(conversationId: string): Promise<Conversation>;
  /** The public ID of a Pi Durable conversation; undefined for one that is not registered. */
  idOf(native: Conversation['id']): Promise<string | undefined>;
  /** Every conversation's public metadata, the archived ones included. */
  list(): Promise<ConversationMetadata[]>;
  /**
   * The owner's and Wivyn's messages in the entries after `after`, oldest first, and the last entry read, so an index
   * reads only what is new. Tool calls, their output and reasoning are left out.
   */
  messages(conversationId: string, after?: number): Promise<{ messages: ConversationMessage[]; last: number | undefined }>;
  /** Every registered public ID; read inside `tx` when given, so a check and a write share one commit. */
  ids(tx?: Tx): Promise<string[]>;
  /** The conversation's admitted request IDs, oldest first. */
  requestIds(conversationId: string): Promise<string[]>;
  /** Give a conversation that still has the default title this one; an owner's rename always wins. */
  nameIfUntitled(conversationId: string, title: string): Promise<void>;
  /** Called after the first message of a conversation that still has the default title is admitted. Returns its removal. */
  onFirstMessage(listener: (conversationId: string, message: string) => void): () => void;
};

/**
 * Conversations: the registry, admission, the transcript, cancellation, projects and the owner's selection.
 * Admission saves the message in the ledger, then submits it; both are idempotent by request ID, so a submit whose
 * reply was lost is resent unchanged, and start-up resubmits whatever the ledger holds.
 */
export default defineVine(ctx => {
  const firstMessage = new Set<(conversationId: string, message: string) => void>();
  let mutations = Promise.resolve();
  let creations = Promise.resolve();
  let stopped = false;
  function serialize<T>(operation: () => Promise<T>, queue: 'mutations' | 'creations' = 'mutations'): Promise<T> {
    const task = (queue === 'mutations' ? mutations : creations).then(() => {
      if (stopped) throw new VineError('runtime_unavailable');
      return operation();
    });
    if (queue === 'mutations') mutations = task.then(() => {}, () => {});
    else creations = task.then(() => {}, () => {});
    return task;
  }
  const harness = () => ctx.harness();
  const models = () => ctx.use<ModelsApi>('models');
  const changed = (conversationId: string) => ctx.emit('changed', { conversationId });
  const registry = async () => RegistrySchema.parse(await harness().snapshot(Registry, context));
  const publicEntry = ({ nativeId: _nativeId, ...entry }: Entry) => ConversationMetadataSchema.parse(entry);

  async function find(conversationId: string) {
    const entry = (await registry()).conversations.find(item => item.conversationId === conversationId);
    if (!entry) throw new VineError('unknown_conversation');
    const conversation = await harness().conversation(entry.nativeId as Conversation['id'], context);
    if (!conversation) throw new Error('missing_native_conversation');
    return { entry, conversation };
  }
  async function ledger(conversation: Conversation) {
    const stored = await harness().snapshot(Admissions, conversation.id, context);
    if (stored === undefined) throw new Error('missing_admission_ledger');
    return LedgerSchema.parse(stored);
  }
  function requireReady() {
    const readiness = models().readiness();
    if (readiness !== 'ready') throw new VineError(readiness === 'unavailable' ? 'runtime_unavailable' : 'agent_not_configured');
  }

  /** The root conversation is registered on first start; an existing but invalid registry is never replaced. */
  async function bootstrap() {
    const root = await harness().root(context);
    const previous = await harness().snapshot(Registry, context);
    await root.commit(async tx => {
      const rootLedger = LedgerSchema.parse(await tx.doc(Admissions, root.id));
      const index = await tx.doc(Registry);
      if (previous === undefined) index.conversations.push({ ...newEntry(rootLedger.conversationId), nativeId: root.id });
      const parsed = RegistrySchema.parse(index);
      if (parsed.conversations[0]?.nativeId !== root.id || parsed.conversations[0].conversationId !== rootLedger.conversationId) throw new Error('invalid_root_mapping');
    }, context);
  }

  /**
   * Every conversation follows the host's extension selection, so stored lists are cleared, and uses the model
   * Models picks for it. All of them are configured before the first submit starts scheduling.
   */
  async function configureAll() {
    const handles: Conversation[] = [];
    for (const entry of (await registry()).conversations) {
      const { conversation } = await find(entry.conversationId);
      if ((await ledger(conversation)).conversationId !== entry.conversationId) throw new Error('invalid_ledger_mapping');
      const agent = await harness().snapshot(AgentDoc, conversation.id, context);
      const model = models().modelFor(agent?.model);
      const change = { ...(agent?.extensions ? { extensions: null } : {}), ...(agent?.tools ? { tools: null } : {}), ...(model && model !== agent?.model ? { model } : {}) };
      if (Object.keys(change).length) await conversation.configure(change, context);
      handles.push(conversation);
    }
    return handles;
  }

  /** A conversation's entries after `after`, oldest first. */
  async function entriesOf(conversation: Conversation, after?: number) {
    const entries: EntryRecord[] = [];
    let cursor: Parameters<typeof conversation.entries>[2];
    do {
      const read = await conversation.entries({ order: 'ascending', ...(after === undefined ? {} : { minEntryId: (after + 1) as EntryId }) }, 500, cursor, context);
      entries.push(...read.items);
      cursor = read.next;
    } while (cursor);
    return entries;
  }

  async function snapshot(conversationId: string, page?: TranscriptPage) {
    const { conversation } = await find(conversationId);
    const deltas = ctx.has('changes') ? await ctx.use<ChangesApi>('changes').turns(conversation.id) : [];
    const stored = await ledger(conversation);
    const records = await conversation.commit(async tx => Promise.all(stored.requests.map(request => tx.submissionByRequest(conversation.id, request.requestId))), context);
    const entries = await entriesOf(conversation);
    const state = await conversation.viewState(context);
    let live: LiveState;
    try { live = structuredClone((state.value.docs['pi.live'] ?? {}) as LiveState); } finally { state.dispose(); }
    const { turns, items } = projectTranscript({ entries, live, ledger: stored.requests, records, deltas, tool: ctx.tool });
    const pending = turns.some(turn => turn.status === 'pending');
    const readiness = models().readiness();
    return SnapshotSchema.parse({ schemaVersion: 2, conversationId: stored.conversationId, turns, ...transcriptPage(items, page),
      progress: { durable: false, observedAt: new Date().toISOString(), agent: readiness,
        state: readiness === 'unavailable' ? 'unavailable' : pending ? readiness === 'ready' ? 'working' : 'awaiting_configuration' : 'idle' } });
  }

  async function submit(input: Submission) {
    requireReady();
    const { conversation } = await find(input.conversationId);
    let first = false;
    await conversation.commit(async tx => {
      const doc = await tx.doc(Admissions, conversation.id);
      LedgerSchema.parse(doc);
      const index = await tx.doc(Registry);
      RegistrySchema.parse(index);
      const entry = index.conversations.find(item => item.conversationId === input.conversationId)!;
      const existing = doc.requests.find(request => request.requestId === input.requestId);
      if (existing && existing.message !== input.message) throw new VineError('request_id_conflict');
      if (existing) return;
      if (entry.archived) throw new VineError('conversation_archived');
      first = doc.requests.length === 0 && entry.title === DEFAULT_TITLE;
      doc.requests.push({ requestId: input.requestId, message: input.message });
      entry.updatedAt = new Date().toISOString();
    }, context);
    await conversation.submit({ type: 'input', content: input.message, requestId: input.requestId }, context);
    changed(input.conversationId);
    if (first) for (const listener of firstMessage) listener(input.conversationId, input.message);
    return AdmissionSchema.parse({ schemaVersion: 1, conversationId: input.conversationId, requestId: input.requestId, durable: true });
  }

  async function update(update: ConversationUpdate) {
    const { conversation } = await find(update.conversationId);
    const cwd = update.action === 'project' && update.cwd !== null ? await projectDirectory(update.cwd) : null;
    const entry = await harness().commit(async tx => {
      const index = await tx.doc(Registry);
      RegistrySchema.parse(index);
      const target = index.conversations.find(item => item.conversationId === update.conversationId)!;
      if (update.action === 'rename') target.title = ConversationTitleSchema.parse(update.title);
      else if (update.action === 'archive') target.archived = update.archived;
      else {
        for (const request of LedgerSchema.parse(await tx.doc(Admissions, conversation.id)).requests) {
          if (turnStatus(await tx.submissionByRequest(conversation.id, request.requestId)) === 'pending') throw new VineError('conversation_busy');
        }
        target.project = cwd ? { cwd, branch: null } : null;
        await configure(tx, conversation.id, { cwd });
      }
      target.updatedAt = new Date().toISOString();
      return publicEntry(RegistrySchema.parse(index).conversations.find(item => item.conversationId === update.conversationId)!);
    }, context);
    changed(entry.conversationId);
    return entry;
  }

  return {
    name: 'conversations',
    essential: true,
    description: 'Conversations, their messages and transcripts.',
    api: {
      resolve: async conversationId => (await find(conversationId)).conversation,
      idOf: async native => (await registry()).conversations.find(entry => entry.nativeId === native)?.conversationId,
      list: async () => (await registry()).conversations.map(publicEntry),
      async messages(conversationId, after) {
        const entries = await entriesOf((await find(conversationId)).conversation, after);
        return { messages: messagesOf(entries), last: entries.at(-1)?.id ?? after };
      },
      ids: async tx => (tx ? RegistrySchema.parse(await tx.doc(Registry)) : await registry()).conversations.map(entry => entry.conversationId),
      requestIds: async conversationId => (await ledger((await find(conversationId)).conversation)).requests.map(request => request.requestId),
      nameIfUntitled: (conversationId, title) => serialize(async () => {
        const named = await harness().commit(async tx => {
          const index = await tx.doc(Registry);
          RegistrySchema.parse(index);
          const entry = index.conversations.find(item => item.conversationId === conversationId);
          if (entry?.title !== DEFAULT_TITLE) return false;
          entry.title = ConversationTitleSchema.parse(title);
          return true;
        }, context);
        if (named) changed(conversationId);
      }),
      onFirstMessage: listener => { firstMessage.add(listener); return () => firstMessage.delete(listener); },
    } satisfies ConversationsApi,
    methods: serve(conversations, {
      async list() {
        const { conversations: entries } = await registry();
        const selected = (await harness().snapshot(Selection, context))?.conversationId;
        return ConversationListSchema.parse({
          conversations: await Promise.all(entries.map(async entry => ({ ...publicEntry(entry), project: entry.project ? { cwd: entry.project.cwd, branch: await projectBranch(entry.project.cwd) } : null }))),
          selectedConversationId: entries.some(entry => entry.conversationId === selected) ? selected : null,
        });
      },
      async select({ conversationId }) {
        await find(conversationId);
        await harness().commit(async tx => { (await tx.doc(Selection)).conversationId = conversationId; }, context);
        return null;
      },
      create: ({ conversationId }) => serialize(async () => {
        const existing = (await registry()).conversations.find(item => item.conversationId === conversationId);
        if (existing) return publicEntry(existing);
        const entry = newEntry(conversationId);
        const model = models().modelFor(undefined);
        await harness().createConversation({ ownership: { kind: 'ownerless' }, ...(model ? { agent: { model } } : {}), init: async (tx, nativeId) => {
          (await tx.doc(Admissions, nativeId)).conversationId = conversationId;
          const index = await tx.doc(Registry);
          RegistrySchema.parse(index);
          index.conversations.push({ ...entry, nativeId });
        } }, context);
        changed(conversationId);
        return ConversationMetadataSchema.parse(entry);
      }, 'creations'),
      update: input => serialize(() => update(input)),
      snapshot: ({ conversationId, page }) => snapshot(conversationId, page),
      submit: input => serialize(() => submit(input)),
      /** Stop the outstanding generation, the live turn and queued inputs. Saved messages stay; repeating is safe. */
      async cancel({ conversationId, requestId }) {
        requireReady();
        const { conversation } = await find(conversationId);
        if (!(await ledger(conversation)).requests.some(request => request.requestId === requestId)) throw new VineError('unknown_request');
        const status = async () => turnStatus(await conversation.commit(async tx => tx.submissionByRequest(conversation.id, requestId), context));
        if (await status() === 'pending') await conversation.abort(context);
        return { requestId, outcome: { status: await status() } };
      },
    }),
    async start() {
      await bootstrap();
      const handles = await configureAll();
      models().onChange(async () => { await configureAll(); });
      if (models().readiness() !== 'ready') return;
      for (const conversation of handles) for (const request of (await ledger(conversation)).requests) {
        await conversation.submit({ type: 'input', content: request.message, requestId: request.requestId }, context);
      }
      harness().resume();
    },
    async stop() {
      stopped = true;
      await Promise.all([mutations, creations]);
    },
  };
});
