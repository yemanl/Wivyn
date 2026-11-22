import type { EvidenceTurn } from '../../runtime/mind.js';
import { stripInner } from '../../runtime/mind-text.js';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { AgentDoc, configure, LiveDoc, type Conversation, type TaskGraph, type TaskGraphWatch, type EntryId, type EntryRecord, type InboxItem, type InboxState, type LiveState, type SubmissionId, type Tx } from '@earendil-works/pi-durable';
import { AdmissionSchema, ConversationListSchema, ConversationMetadataSchema, ConversationTitleSchema, conversations, DequeueOutcomeSchema, serve, SnapshotSchema, ModuleError, ThinkingLevelSchema, type ConversationMetadata, type ConversationUpdate, type MessageImage, type QueuedInput, type Submission, type ThinkingLevel, type TranscriptPage, type Turn } from '@wivyn/protocol';
import { BACKGROUND_CONTEXT as context, defineModule } from '../../runtime/module.js';
import { inputOf, storedImages, waitingImages } from './input.js';
import { projectBranch, projectDirectory } from './project.js';
import { projectList } from './projects.js';
import { Admissions, DEFAULT_TITLE, LedgerSchema, newEntry, Registry, RegistrySchema, Selection, type AdmittedSnapshot, type Entry, type Inherited } from './registry.js';
import { messagesOf, projectTranscript, transcriptPage, turnStatus, type ConversationMessage, type Request } from './transcript.js';

export type { ConversationMessage } from './transcript.js';
export type { InputContribution, InputPart } from './input.js';

export type WorkingActivity = {origin:'owner'|'pulse';ownerMessage?:boolean};
export type SettledRun = { at: number; requestId: string; entry: number; throughEntry: number; text: string; tokens: number; owner: string; wivyn: string; attachments: boolean };

/** What other Modules get from `use('conversations')`. */
export type ConversationsApi = {
  /** The Pi Durable conversation behind a public ID, a child's too; `unknown_conversation` otherwise. */
  resolve(conversationId: string): Promise<Conversation>;
  /** The public ID of a Pi Durable conversation; undefined for one that is not registered. */
  idOf(native: Conversation['id']): Promise<string | undefined>;
  /** Creation timestamp (ms) of a registered conversation; undefined if not found. */
  createdAtOf(native: Conversation['id']): Promise<number | undefined>;
  /**
   * The public ID of the owner's conversation a Pi Durable conversation works for: its own, or a child's top parent's,
   * so what a subagent leaves running shows where the owner looks. Undefined for one that is not registered.
   */
  rootOf(native: Conversation['id']): Promise<string | undefined>;
  /**
   * Attribution for an active tool call in `native`: the root owner conversation, the child conversation (when running
   * inside a subagent), and the root conversation's currently active `requestId` (if one is running).
   */
  activeTurnOf(native: Conversation['id']): Promise<{
    rootConversationId: string;
    childConversationId?: string | undefined;
    rootRequestId?: string | undefined;
    origin?:'owner'|'pulse';
  } | undefined>;
  /** Public IDs of direct child conversations registered under `parentConversationId`. */
  childrenOf(parentConversationId: string): Promise<string[]>;
  /** The public metadata of every conversation of the owner's, the archived ones included; children are not listed. */
  list(): Promise<ConversationMetadata[]>;
  exploration(input:{conversationId:string;cwd:string;title:string}):Promise<Conversation>;
  appendExploration(input:{conversationId:string;requestId:string;message:string}):ReturnType<Conversation['submit']>;
  projectDirectories():Promise<readonly string[]>;
  workspaces():Promise<(ConversationMetadata&{origin?:'owner'|'pulse'})[]>;
  ownerWorkspaces():Promise<ConversationMetadata[]>;
  /**
   * The owner's and Wivyn's messages in the entries after `after`, oldest first, and the last entry read, so an index
   * reads only what is new. Tool calls, their output and reasoning are left out.
   */
  messages(conversationId: string, after?: number): Promise<{ messages: ConversationMessage[]; last: number | undefined }>;
  /** The public ID of every conversation of the owner's; read inside `tx` when given, so a check and a write share one commit. */
  ids(tx?: Tx, options?:{includeExploration?:boolean}): Promise<string[]>;
  /** The conversation's admitted request IDs, oldest first. */
  requestIds(conversationId: string): Promise<string[]>;
  /** The conversation's turns, oldest first: each admitted message and how it settled. */
  turns(conversationId: string): Promise<Turn[]>;
  /** Root mind work ranges from durable admissions; inherited turns are already accounted for. */
  settledRuns(conversationId: string): Promise<SettledRun[]>;
  /** The active context boundary changes after compaction/context edits, clearing per-context mind exclusions. */
  inputState(conversationId: string): Promise<{ root: boolean; epoch: number }>;
  evidenceTurns(conversationId: string): Promise<readonly EvidenceTurn[]>;
  requestEntry(conversationId: string, requestId: string): Promise<number | undefined>;
  /**
   * A new conversation of the owner's, titled `title`, with this one's history up to just before `requestId`'s
   * message: the turns before it, as they settled, its agent and project, and every conversation document as its
   * definition forks. This conversation stays as it is. Refused while a turn of it is pending.
   */
  fork(conversationId: string, requestId: string, title: string): Promise<ConversationMetadata>;
  /**
   * Runs `operation` inside the same exclusive mutation queue that serializes `submit`, `update` and `fork`, so
   * `rewind.apply` can validate, restore files and publish its fork without concurrent submissions interleaving.
   */
  withMutationLock<T>(operation: () => Promise<T>): Promise<T>;
  /**
   * Forks `conversationId` before `requestId` while the caller ALREADY holds `withMutationLock`. Optionally pins
   * `forkConversationId` for idempotent crash-recovery replay and selects the forked conversation.
   */
  forkUnlocked(options: {
    conversationId: string;
    requestId: string;
    title: string;
    forkConversationId?: string | undefined;
    select?: boolean | undefined;
  }): Promise<ConversationMetadata>;
  /** Whether `conversationId` (or any child subagent of it) currently has pending/live work in the task graph. */
  isWorking(conversationId: string): boolean;
  /** Give a conversation that still has the default title this one; an owner's rename always wins. */
  nameIfUntitled(conversationId: string, title: string): Promise<void>;
  /** Called after the first message of a conversation that still has the default title is admitted. Returns its removal. */
  onFirstMessage(listener: (conversationId: string, message: string) => void): () => void;
  /** Called when one of the owner's conversations starts or stops working, its subagents included. Returns its removal. */
  onWorking(listener: (conversationId: string, working: boolean, activity?:WorkingActivity) => void): () => void;
  /**
   * Make `native`, a conversation a Module has just created in `tx` for one of its calls, a child of `parent`: it gets a
   * public ID and `title`, and its first message is recorded under `requestId`, so its transcript reads like any other.
   * The Module submits that message itself. A child is never listed and the owner cannot act on it. Returns the public ID;
   * calling again for the same conversation returns it unchanged.
   */
  child(tx: Tx, native: Conversation['id'], child: { parent: string; title: string; requestId: string; message: string }): Promise<string>;
};

declare module '../../runtime/module.js' {
  interface ContributionPoints { 'conversations.recovery': () => Promise<void> }
  interface ModuleApis { conversations: ConversationsApi }
}

/**
 * Conversations: the registry, admission, the transcript, cancellation, projects and the owner's selection.
 * Admission saves the message in the ledger, then submits it; both are idempotent by request ID, so a submit whose
 * reply was lost is resent unchanged, and start-up resubmits whatever the ledger holds.
 */
export default defineModule(ctx => {
  const projects = projectList(join(ctx.home, 'projects.json'), ctx.now);
  const firstMessage = new Set<(conversationId: string, message: string) => void>();
  const workingListeners = new Set<(conversationId: string, working: boolean, activity?:WorkingActivity) => void>();
  let mutations = Promise.resolve();
  let creations = Promise.resolve();
  let stopped = false;
  let recovery: Promise<void> | undefined;
  /** The owner's conversations with live work: their own runs or a child's, read from the task graph. */
  let working = new Set<string>();
  let graph: TaskGraphWatch | undefined;
  function serialize<T>(operation: () => Promise<T>, queue: 'mutations' | 'creations' = 'mutations'): Promise<T> {
    const task = (queue === 'mutations' ? mutations : creations).then(() => {
      if (stopped) throw new ModuleError('runtime_unavailable');
      return operation();
    });
    if (queue === 'mutations') mutations = task.then(() => {}, () => {});
    else creations = task.then(() => {}, () => {});
    return task;
  }
  const harness = () => ctx.harness();
  const models = () => ctx.use('models');
  const changed = (conversationId: string) => ctx.emit('changed', { conversationId });
  const registry = async () => RegistrySchema.parse(await harness().snapshot(Registry, context));
  const publicEntry = ({ nativeId: _nativeId, parent: _parent, origin: _origin, ...entry }: Entry) => ConversationMetadataSchema.parse(entry);
  /** Roots retain pulse sessions for internal recovery and evidence, while owner lists omit them. */
  const roots = async () => (await registry()).conversations.filter(entry => !entry.parent);
  const owned = async () => (await roots()).filter(entry => entry.origin !== 'pulse');
  let workspaceCursor=0;
  const ownerWorkspaceIndices:number[]=[];
  async function ownerWorkspaces(){
    const index=await harness().snapshot(Registry,context);
    if(!index)throw new Error('missing_conversation_registry');
    // Registry entries are append-only; activity changes only the existing row's fields.
    for(;workspaceCursor<index.conversations.length;workspaceCursor++){
      const entry=index.conversations[workspaceCursor]!;
      if(!entry.parent&&entry.origin!=='pulse')ownerWorkspaceIndices.push(workspaceCursor);
    }
    return ownerWorkspaceIndices.flatMap(i=>{
      const entry=index.conversations[i]!;
      if(entry.parent||entry.origin==='pulse')return [];
      const {nativeId:_nativeId,parent:_parent,origin:_origin,...metadata}=entry;
      return [ConversationMetadataSchema.parse(metadata)];
    });
  }

  /** A conversation by public ID. A child is found only for reading (`children`); the owner never acts on one. */
  async function find(conversationId: string, children = false) {
    const entry = (await registry()).conversations.find(item => item.conversationId === conversationId && (children || !item.parent));
    if (!entry) throw new ModuleError('unknown_conversation');
    const conversation = await harness().conversation(entry.nativeId as Conversation['id'], context);
    if (!conversation) throw new Error('missing_native_conversation');
    return { entry, conversation };
  }
  async function ledger(conversation: Conversation) {
    const stored = await harness().snapshot(Admissions, conversation.id, context);
    if (stored === undefined) throw new Error('missing_admission_ledger');
    return LedgerSchema.parse(stored);
  }
  /** The conversation's admitted requests, oldest first, with how each settled and the entry its message is in. */
  async function requests(conversation: Conversation): Promise<Request[]> {
    const stored = await ledger(conversation);
    return conversation.commit(async tx => Promise.all(stored.requests.map(async ({ requestId, message, images, files, inherited }) => {
      if (inherited) return { requestId, message, images, files, status: inherited.status, entry: inherited.entry as EntryId };
      const record = await tx.submissionByRequest(conversation.id, requestId);
      return { requestId, message, images, files, status: turnStatus(record), entry: record?.type === 'input' ? record.entry : undefined };
    })), context);
  }
  const waiting = waitingImages(() => ctx.directory);
  const attachments = storedImages(() => ctx.directory);
  /** What the model reads of a message: its text, its images and what the Modules add for it. */
  async function contentOf(entry: Entry, requestId: string, message: string, images: readonly MessageImage[], files: readonly string[]) {
    const added = await Promise.all(ctx.contributions('conversations.input').map(contribute =>
      contribute({ conversationId: entry.conversationId, requestId, message, files, cwd: entry.project?.cwd ?? null }).then(parts => [...parts], () => [])));
    return inputOf(message, images, added, files);
  }
  function sameFiles(left: readonly string[] | undefined, right: readonly string[] | undefined) {
    const a = left ?? [];
    const b = right ?? [];
    return a.length === b.length && a.every((file, index) => file === b[index]);
  }
  function sameSubmission(existing: { message: string; images?: number | undefined; files?: string[] | undefined; mode?: 'followUp' | 'steer' | undefined }, input: Submission) {
    return existing.message === input.message
      && (existing.images ?? 0) === (input.images?.length ?? 0)
      && sameFiles(existing.files, input.files)
      && existing.mode === input.mode;
  }
  function titleSeed(input: Submission) {
    if (input.message) return input.message;
    return [...(input.files ?? []), ...(input.images?.length ? [`${input.images.length} image(s)`] : [])].join(', ');
  }
  function requireReady() {
    const readiness = models().readiness();
    if (readiness !== 'ready') throw new ModuleError(readiness === 'unavailable' ? 'runtime_unavailable' : 'agent_not_configured');
  }

  /** The root conversation is registered on first start; an existing but invalid registry is never replaced. */
  async function bootstrap() {
    const root = await harness().root(context);
    const previous = await harness().snapshot(Registry, context);
    await root.commit(async tx => {
      const rootLedger = LedgerSchema.parse(await tx.doc(Admissions, root.id));
      const index = await tx.doc(Registry);
      if (previous === undefined) index.conversations.push({ ...newEntry(rootLedger.conversationId, ctx.now()), nativeId: root.id });
      const parsed = RegistrySchema.parse(index);
      if (parsed.conversations[0]?.nativeId !== root.id || parsed.conversations[0].conversationId !== rootLedger.conversationId) throw new Error('invalid_root_mapping');
    }, context);
  }

  /**
   * Every conversation of the owner's follows the host's extension selection, so stored lists are cleared, and uses the
   * model Models picks for it. All of them are configured before the first submit starts scheduling. A child keeps the
   * agent its Module gave it and is driven by that Module, so it is left alone.
   */
  async function configureAll(previousThinking?: ReadonlyMap<string, ThinkingLevel>) {
    const handles: Conversation[] = [];
    for (const entry of await roots()) {
      const { conversation } = await find(entry.conversationId);
      if ((await ledger(conversation)).conversationId !== entry.conversationId) throw new Error('invalid_ledger_mapping');
      await configureOne(conversation, previousThinking);
      handles.push(conversation);
    }
    return handles;
  }
  async function configureOne(conversation: Conversation, previousThinking?: ReadonlyMap<string, ThinkingLevel>) {
    const agent = await harness().snapshot(AgentDoc, conversation.id, context);
    const model = models().modelFor(agent?.model);
    const switchedModel = Boolean(model && (model.provider !== agent?.model?.provider || model.modelId !== agent?.model?.modelId));
    const parsedThinking = ThinkingLevelSchema.safeParse(agent?.thinkingLevel);
    const savedThinking = parsedThinking.success ? parsedThinking.data : undefined;
    const previousDefault = agent?.model ? previousThinking?.get(`${agent.model.provider}/${agent.model.modelId}`) : undefined;
    const followsDefault = switchedModel || savedThinking === undefined || (previousDefault !== undefined && savedThinking === previousDefault);
    const thinkingLevel = models().thinkingFor(model, followsDefault ? undefined : savedThinking);
    const change = {
      ...(agent?.extensions ? { extensions: null } : {}),
      ...(agent?.tools ? { tools: null } : {}),
      ...(switchedModel && model ? { model } : {}),
      ...(model && thinkingLevel !== agent?.thinkingLevel ? { thinkingLevel } : {}),
    };
    if (Object.keys(change).length) await conversation.configure(change, context);
  }

  async function fork(
    conversationId: string,
    requestId: string,
    title: string,
    options: { forkConversationId?: string | undefined; select?: boolean | undefined; inclusive?: boolean | undefined } = {},
  ) {
    if (options.forkConversationId) {
      const already = (await registry()).conversations.find(item => item.conversationId === options.forkConversationId && !item.parent);
      if (already) {
        if (options.select) {
          await harness().commit(async tx => { (await tx.doc(Selection)).conversationId = already.conversationId; }, context);
        }
        return publicEntry(already);
      }
    }

    const { entry: source, conversation } = await find(conversationId);
    const storedLedger = await ledger(conversation);
    const all = await requests(conversation);
    const index = all.findIndex(request => request.requestId === requestId);
    const cut = all[index];
    const cutRaw = storedLedger.requests.find(item => item.requestId === requestId);
    if (!cut || cut.entry === undefined) throw new ModuleError('unknown_request');
    if (all.some(request => request.status === 'pending') || working.has(conversationId)) {
      throw new ModuleError('conversation_busy');
    }

    const inclusive = options.inclusive ?? false;
    let at: EntryId | undefined;
    if (inclusive) {
      const nextPlaced = all.slice(index + 1).find(item => item.entry !== undefined);
      if (nextPlaced && nextPlaced.entry !== undefined) {
        at = (await conversation.entries({ maxEntryId: (nextPlaced.entry - 1) as EntryId }, 1, undefined, context)).items[0]?.id;
      } else {
        at = (await conversation.entries({}, 1, undefined, context)).items[0]?.id;
      }
    } else {
      // The last entry before the message; a fork includes the entry it is made at.
      at = (await conversation.entries({ maxEntryId: (cut.entry - 1) as EntryId }, 1, undefined, context)).items[0]?.id;
    }
    // Requests that never reached the history (stopped while queued) have nothing to carry over.
    const kept = all.slice(0, inclusive ? index + 1 : index).flatMap(item => {
      if (item.entry === undefined) return [];
      const raw = storedLedger.requests.find(r => r.requestId === item.requestId);
      const snap: AdmittedSnapshot | undefined = raw?.snapshot ? {
        ...(raw.snapshot.projectCwd !== undefined ? { projectCwd: raw.snapshot.projectCwd } : {}),
        ...(raw.snapshot.model ? { model: raw.snapshot.model } : {}),
        ...(raw.snapshot.thinkingLevel ? { thinkingLevel: raw.snapshot.thinkingLevel } : {}),
      } : undefined;
      return [{
        requestId: item.requestId,
        message: item.message,
        ...(item.images ? { images: item.images } : {}),
        ...(item.files?.length ? { files: item.files } : {}),
        ...(snap ? { snapshot: snap } : {}),
        inherited: { entry: item.entry, status: item.status as Inherited['status'] },
      }];
    });

    const historicalCwd = cutRaw?.snapshot && 'projectCwd' in cutRaw.snapshot
      ? (cutRaw.snapshot.projectCwd ?? null)
      : (source.project?.cwd ?? null);
    const forkId = options.forkConversationId ?? randomUUID();
    const entry = {
      ...newEntry(forkId, ctx.now()),
      title: ConversationTitleSchema.parse(title),
      project: historicalCwd ? { cwd: historicalCwd, branch: null } : null,
    };

    const resolvedPreTurnModel = cutRaw?.snapshot?.model ? models().modelFor(cutRaw.snapshot.model) : models().modelFor(undefined);
    const resolvedPreTurnThinking = models().thinkingFor(resolvedPreTurnModel, cutRaw?.snapshot?.thinkingLevel);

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
          ...(resolvedPreTurnModel ? { model: resolvedPreTurnModel, thinkingLevel: resolvedPreTurnThinking } : {}),
        });
      } else if (historicalCwd !== (source.project?.cwd ?? null)) {
        await configure(tx, nativeId, { cwd: historicalCwd });
      }
    };

    const created = at === undefined
      ? await harness().createConversation({ ownership: { kind: 'ownerless' }, init }, context)
      : await conversation.fork(at, { ownership: { kind: 'ownerless' }, init }, context);
    await configureOne(created);
    changed(entry.conversationId);
    return ConversationMetadataSchema.parse(entry);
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
    const { conversation } = await find(conversationId, true);
    const stored = await ledger(conversation);
    const admitted = await requests(conversation);
    const entries = await entriesOf(conversation);
    const state = await conversation.viewState(context);
    let live: LiveState;
    let inboxItems: InboxItem[];
    try {
      live = structuredClone((state.value.docs['pi.live'] ?? {}) as LiveState);
      inboxItems = structuredClone(((state.value.docs['pi.inbox'] as InboxState | undefined)?.items) ?? []);
    } finally { state.dispose(); }
    const queuedInbox = inboxItems.filter((item): item is Extract<InboxItem, { mode: 'steer' | 'followUp' }> => item.mode === 'steer' || item.mode === 'followUp');
    let queued: QueuedInput[] = [];
    if (queuedInbox.length > 0) {
      const bySubmissionId = await conversation.commit(async tx => {
        const map = new Map<SubmissionId, (typeof stored.requests)[number]>();
        for (const req of stored.requests) {
          if (req.inherited) continue;
          const record = await tx.submissionByRequest(conversation.id, req.requestId);
          if (record) map.set(record.id, req);
        }
        return map;
      }, context);
      queued = queuedInbox.flatMap(item => {
        const req = bySubmissionId.get(item.id);
        if (!req) return [];
        return [{
          requestId: req.requestId,
          message: req.message,
          mode: item.mode,
          ...(req.images ? { images: req.images } : {}),
          ...(req.files?.length ? { files: req.files } : {}),
        }];
      });
    }
    const requestOfEntry = new Map(admitted.flatMap(request => request.entry === undefined ? [] : [[request.entry, request.requestId] as const]));
    for (const entry of entries) {
      for (const message of entry.model ?? []) {
        if (entry.kind !== 'pi.user' || message.role !== 'user' || !Array.isArray(message.content)) continue;
        const imageBlocks = (message.content as Array<{ type?: string; data?: string; mimeType?: string }>)
          .filter((b): b is { type: 'image'; data: string; mimeType: string } => b.type === 'image' && typeof b.data === 'string' && typeof b.mimeType === 'string');
        if (!imageBlocks.length) continue;
        const key = requestOfEntry.get(entry.id) ?? `${conversationId}-entry-${entry.id}`;
        await attachments.materialize(key, imageBlocks).catch(() => {});
      }
    }
    const { turns, items } = projectTranscript({
      entries,
      live,
      requests: admitted,
      tool: ctx.tool,
      imagePathsFor: (requestId, entryId) => attachments.paths(requestId ?? `${conversationId}-entry-${entryId}`),
    });
    const pending = turns.some(turn => turn.status === 'pending');
    const readiness = models().readiness();
    return SnapshotSchema.parse({ schemaVersion: 2, conversationId: stored.conversationId, turns, queued, ...transcriptPage(items, page),
      progress: { durable: false, observedAt: new Date(ctx.now()).toISOString(), agent: readiness,
        state: readiness === 'unavailable' ? 'unavailable' : pending ? readiness === 'ready' ? 'working' : 'awaiting_configuration' : 'idle' } });
  }

  async function submit(input: Submission) {
    requireReady();
    const { entry, conversation } = await find(input.conversationId);
    if (input.images && !models().seesImages((await conversation.agent(context)).model)) throw new ModuleError('images_not_supported');
    const prior = (await ledger(conversation)).requests.find(request => request.requestId === input.requestId);
    if (prior && !sameSubmission(prior, input)) throw new ModuleError('request_id_conflict');
    let first = false;
    if (input.images && !prior) {
      await waiting.keep(input.requestId, input.images);
      await attachments.save(input.requestId, input.images).catch(() => {});
    }
    try {
      await conversation.commit(async tx => {
        const doc = await tx.doc(Admissions, conversation.id);
        LedgerSchema.parse(doc);
        const index = await tx.doc(Registry);
        RegistrySchema.parse(index);
        const entry = index.conversations.find(item => item.conversationId === input.conversationId)!;
        const existing = doc.requests.find(request => request.requestId === input.requestId);
        if (existing && !sameSubmission(existing, input)) throw new ModuleError('request_id_conflict');
        if (existing) return;
        if (entry.archived) throw new ModuleError('conversation_archived');
        first = doc.requests.length === 0 && entry.title === DEFAULT_TITLE;
        const agentDoc = await tx.doc(AgentDoc, conversation.id);
        const parsedThinking = ThinkingLevelSchema.safeParse(agentDoc.thinkingLevel);
        doc.requests.push({
          requestId: input.requestId,
          admittedAt: ctx.now(),
          message: input.message,
          ...(input.images?.length ? { images: input.images.length } : {}),
          ...(input.files?.length ? { files: input.files } : {}),
          ...(input.mode ? { mode: input.mode } : {}),
          snapshot: {
            projectCwd: entry.project?.cwd ?? null,
            ...(agentDoc.model ? { model: { provider: agentDoc.model.provider, modelId: agentDoc.model.modelId } } : {}),
            ...(parsedThinking.success ? { thinkingLevel: parsedThinking.data } : {}),
          },
        });
        entry.updatedAt = new Date(ctx.now()).toISOString();
      }, context);
    } catch (error) {
      if (!prior) await waiting.drop(input.requestId);
      throw error;
    }
    for(const listener of workingListeners)listener(input.conversationId,true,{origin:entry.origin??'owner',ownerMessage:true});
    // A message the model already has is not read again: Pi Durable admits a request ID once.
    if (!await submitted(conversation, input.requestId)) {
      const content = await contentOf(entry, input.requestId, input.message, input.images ?? [], input.files ?? []);
      // Native submission enables all saved scheduling, so recovery preparation must precede it.
      await recovery;
      await conversation.submit({ type: 'input', content, requestId: input.requestId, ...(input.mode ? { whenBusy: input.mode } : {}) }, context);
    }
    await waiting.drop(input.requestId);
    changed(input.conversationId);
    const seed = titleSeed(input);
    if (first && seed) for (const listener of firstMessage) listener(input.conversationId, seed);
    return AdmissionSchema.parse({ schemaVersion: 1, conversationId: input.conversationId, requestId: input.requestId, durable: true });
  }
  const submitted = async (conversation: Conversation, requestId: string) =>
    (await conversation.commit(tx => tx.submissionByRequest(conversation.id, requestId), context)) !== undefined;

  /** Track which conversations work; each one that starts or stops changes the list. */
  async function track(tasks: TaskGraph['tasks']) {
    const next = new Set<string>();
    for (const task of Object.values(tasks)) {
      if (task.background) continue;
      const id = await rootOf(task.conversationId);
      if (id) next.add(id);
    }
    const flipped = [...next].filter(id => !working.has(id)).concat([...working].filter(id => !next.has(id)));
    working = next;
    for (const id of flipped) {
      changed(id);
      const entry=(await registry()).conversations.find(entry=>entry.conversationId===id);
      for (const listener of workingListeners) listener(id, next.has(id),{origin:entry?.origin??'owner'});
    }
  }
  async function rootOf(native: Conversation['id']) {
    const { conversations: entries } = await registry();
    const byId = new Map(entries.map(item => [item.conversationId, item]));
    let entry = entries.find(item => item.nativeId === native);
    while (entry?.parent) entry = byId.get(entry.parent);
    return entry?.conversationId;
  }

  async function activeTurnOf(native: Conversation['id']) {
    const { conversations: entries } = await registry();
    const byId = new Map(entries.map(item => [item.conversationId, item]));
    const selfEntry = entries.find(item => item.nativeId === native);
    if (!selfEntry) return undefined;
    let rootEntry: Entry | undefined = selfEntry;
    while (rootEntry?.parent) rootEntry = byId.get(rootEntry.parent);
    if (!rootEntry) return undefined;

    const rootConv = await harness().conversation(rootEntry.nativeId as Conversation['id'], context);
    let rootRequestId: string | undefined;
    if (rootConv) {
      const turns = await requests(rootConv);
      rootRequestId = turns.find(item => item.status === 'pending')?.requestId;
    }

    return {
      rootConversationId: rootEntry.conversationId,
      ...(selfEntry.parent ? { childConversationId: selfEntry.conversationId } : {}),
      ...(rootRequestId ? { rootRequestId,origin:(await ledger(rootConv!)).requests.find(row=>row.requestId===rootRequestId)?.origin??'owner' as const } : {}),
    };
  }

  async function childrenOf(parentConversationId: string): Promise<string[]> {
    const { conversations: entries } = await registry();
    return entries.filter(item => item.parent === parentConversationId).map(item => item.conversationId);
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
          if (!request.inherited && turnStatus(await tx.submissionByRequest(conversation.id, request.requestId)) === 'pending') throw new ModuleError('conversation_busy');
        }
        target.project = cwd ? { cwd, branch: null } : null;
        await configure(tx, conversation.id, { cwd });
      }
      target.updatedAt = new Date(ctx.now()).toISOString();
      return publicEntry(RegistrySchema.parse(index).conversations.find(item => item.conversationId === update.conversationId)!);
    }, context);
    changed(entry.conversationId);
    return entry;
  }

  return {
    name: 'conversations',
    description: 'Conversations, their messages and transcripts.',
    api: {
      resolve: async conversationId => (await find(conversationId, true)).conversation,
      idOf: async native => (await registry()).conversations.find(entry => entry.nativeId === native)?.conversationId,
      createdAtOf: async native => {
        const created = (await registry()).conversations.find(entry => entry.nativeId === native)?.createdAt;
        return created ? Date.parse(created) : undefined;
      },
      exploration: input => serialize(async()=>{
        const existing=(await registry()).conversations.find(row=>row.conversationId===input.conversationId);
        if(existing){if(existing.origin!=='pulse')throw new Error('exploration_identity_conflict');return (await find(input.conversationId)).conversation;}
        const cwd=await projectDirectory(input.cwd),model=models().modelFor(undefined),thinkingLevel=models().thinkingFor(model);
        const conversation=await harness().createConversation({ownership:{kind:'ownerless'},...(model?{agent:{model,thinkingLevel}}:{}),init:async(tx,nativeId)=>{
          (await tx.doc(Admissions,nativeId)).conversationId=input.conversationId;
          await configure(tx,nativeId,{cwd});
          (await tx.doc(Registry)).conversations.push({...newEntry(input.conversationId,ctx.now()),title:ConversationTitleSchema.parse(input.title.slice(0,100)),project:{cwd,branch:null},origin:'pulse',nativeId});
        }},context);
        return conversation;
      },'creations'),
      async appendExploration({conversationId,requestId,message}){
        const {entry,conversation}=await find(conversationId);if(entry.origin!=='pulse')throw new Error('not_exploration');
        await conversation.commit(async tx=>{const doc=await tx.doc(Admissions,conversation.id);if(!doc.requests.some(row=>row.requestId===requestId))doc.requests.push({requestId,message,origin:'pulse',admittedAt:ctx.now()});},context);
        return conversation.submit({type:'input',content:message,requestId},context);
      },
      rootOf,
      activeTurnOf,
      childrenOf,
      list: async () => (await owned()).map(publicEntry),
      projectDirectories:async()=>projects.directories((await owned()).map(publicEntry)),
      workspaces: async () => (await roots()).map(entry=>({...publicEntry(entry),...entry.origin?{origin:entry.origin}:{}})),
      ownerWorkspaces,
      async messages(conversationId, after) {
        const { conversation } = await find(conversationId, true);
        const [entries, admitted] = await Promise.all([entriesOf(conversation, after), requests(conversation)]);
        return { messages: messagesOf(entries, admitted), last: entries.at(-1)?.id ?? after };
      },
      ids: async (tx,options) => (tx ? RegistrySchema.parse(await tx.doc(Registry)) : await registry()).conversations.filter(entry => !entry.parent&&(options?.includeExploration||entry.origin!=='pulse')).map(entry => entry.conversationId),
      requestIds: async conversationId => (await ledger((await find(conversationId, true)).conversation)).requests.map(request => request.requestId),
      turns: async conversationId => (await requests((await find(conversationId, true)).conversation)).map(({ requestId, message, images, files, status }) => ({
        requestId,
        message,
        ...(images ? { images } : {}),
        ...(files?.length ? { files } : {}),
        status,
      })),
      async evidenceTurns(conversationId) {
        const { conversation,entry } = await find(conversationId, true);
        const [entries, admitted,stored] = await Promise.all([entriesOf(conversation), requests(conversation),ledger(conversation)]);
        const messages = messagesOf(entries, admitted);
        return admitted.flatMap((request,index) => {
          if (request.entry === undefined) return [];
          const next = admitted.slice(index+1).find(r => r.entry !== undefined)?.entry ?? Infinity;
          return [{requestId:request.requestId,entry:request.entry,owner:stored.requests.find(row=>row.requestId===request.requestId)?.origin==='pulse'?'':stripInner(request.message),wivyn:stripInner(messages.filter(m => m.role === 'wivyn' && m.entry >= request.entry! && m.entry < next).map(m => m.text).join('\n\n'))}];
        });
      },
      async requestEntry(conversationId, requestId) {
        const { conversation } = await find(conversationId, true);
        return (await requests(conversation)).find(request => request.requestId === requestId)?.entry;
      },
      async inputState(conversationId) {
        const { conversation, entry } = await find(conversationId, true);
        const marker = await conversation.commit(tx => tx.latestHeadMarker(conversation.id), context);
        return { root: !entry.parent, epoch: marker?.id ?? 0 };
      },
      async settledRuns(conversationId) {
        const { conversation, entry } = await find(conversationId, true);
        if (entry.parent) return [];
        const [entries, admitted, stored] = await Promise.all([entriesOf(conversation), requests(conversation), ledger(conversation)]);
        const inherited = new Set<string>(stored.requests.filter(r => r.inherited).map(r => r.requestId));
        const messages = messagesOf(entries, admitted);
        const result: SettledRun[] = [];
        for (let i = 0; i < admitted.length; i++) {
          const request = admitted[i]!;
          if (request.status === 'pending') break;
          const admission = stored.requests.find(row => row.requestId === request.requestId);
          // Pre-mind admissions cannot become evidence through startup reconciliation.
          if (request.entry === undefined || inherited.has(request.requestId) || admission?.admittedAt === undefined) continue;
          const next = admitted.slice(i + 1).find(r => r.entry !== undefined)?.entry ?? Infinity;
          const range = entries.filter(e => e.id >= request.entry! && e.id < next);
          const throughEntry = range.at(-1)?.id ?? request.entry;
          const text = messages.filter(m => m.entry >= request.entry! && m.entry <= throughEntry).map(m => m.text).join('\n');
          const wivyn = stripInner(messages.filter(m => m.entry >= request.entry! && m.entry <= throughEntry && m.role === 'wivyn').map(m => m.text).join('\n\n'));
          result.push({ at: admission.admittedAt, requestId: request.requestId, entry: request.entry, throughEntry, text, tokens: Buffer.byteLength(text, 'utf8'), owner: stored.requests.find(row=>row.requestId===request.requestId)?.origin==='pulse'?'':stripInner(request.message), wivyn, attachments: Boolean(request.images || request.files?.length) });
        }
        return result;
      },
      fork: (conversationId, requestId, title) => serialize(() => fork(conversationId, requestId, title)),
      withMutationLock: operation => serialize(operation),
      forkUnlocked: ({ conversationId, requestId, title, forkConversationId, select }) =>
        fork(conversationId, requestId, title, { forkConversationId, select }),
      isWorking: conversationId => working.has(conversationId),
      async child(tx, native, { parent, title, requestId, message }) {
        const index = await tx.doc(Registry);
        RegistrySchema.parse(index);
        const existing = index.conversations.find(entry => entry.nativeId === native);
        if (existing) return existing.conversationId;
        if (!index.conversations.some(entry => entry.conversationId === parent)) throw new ModuleError('unknown_conversation');
        const ledger = await tx.doc(Admissions, native);
        ledger.requests.push({ requestId, message });
        const { conversationId } = LedgerSchema.parse(ledger);
        index.conversations.push({ ...newEntry(conversationId, ctx.now()), title: ConversationTitleSchema.parse(title), nativeId: native, parent });
        return conversationId;
      },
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
      onWorking: listener => { workingListeners.add(listener); return () => workingListeners.delete(listener); },
    } satisfies ConversationsApi,
    methods: serve(conversations, {
      list: () => serialize(async () => {
        const entries = await owned();
        const selected = (await harness().snapshot(Selection, context))?.conversationId;
        return ConversationListSchema.parse({
          conversations: await Promise.all(entries.map(async entry => ({ ...publicEntry(entry), project: entry.project ? { cwd: entry.project.cwd, branch: await projectBranch(entry.project.cwd) } : null }))),
          projects: await projects.list(entries.map(publicEntry)),
          selectedConversationId: entries.some(entry => entry.conversationId === selected) ? selected : null,
          working: entries.filter(entry => working.has(entry.conversationId)).map(entry => entry.conversationId),
        });
      }),
      project: input => serialize(async () => {
        const result = await projects.update(input, (await owned()).map(publicEntry));
        ctx.emit('projectsChanged', {});
        return result;
      }),
      select: ({ conversationId }) => serialize(async () => {
        const { entry } = await find(conversationId);
        if (entry.project) await projects.touch(entry.project.cwd, (await owned()).map(publicEntry));
        await harness().commit(async tx => { (await tx.doc(Selection)).conversationId = conversationId; }, context);
        if (entry.project) ctx.emit('projectsChanged', {});
        return null;
      }),
      create: ({ conversationId, cwd: requestedCwd }) => serialize(async () => {
        const existing = (await registry()).conversations.find(item => item.conversationId === conversationId);
        if (existing) return publicEntry(existing);
        const cwd = requestedCwd === undefined ? null : await projectDirectory(requestedCwd);
        const entry = { ...newEntry(conversationId, ctx.now()), project: cwd ? { cwd, branch: null } : null };
        const model = models().modelFor(undefined);
        const thinkingLevel = models().thinkingFor(model);
        await harness().createConversation({ ownership: { kind: 'ownerless' }, ...(model ? { agent: { model, thinkingLevel } } : {}), init: async (tx, nativeId) => {
          (await tx.doc(Admissions, nativeId)).conversationId = conversationId;
          if (cwd) await configure(tx, nativeId, { cwd });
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
        const status = async () => {
          const request = (await requests(conversation)).find(item => item.requestId === requestId);
          if (!request) throw new ModuleError('unknown_request');
          return request.status;
        };
        if (await status() === 'pending') {
          const childIds = await childrenOf(conversationId);
          await Promise.all([
            conversation.abort(context),
            ...childIds.map(async childId => {
              const childConv = await find(childId, true).then(found => found.conversation, () => undefined);
              await childConv?.abort(context).catch(() => {});
            }),
          ]);
        }
        return { requestId, outcome: { status: await status() } };
      },
      dequeue: ({ conversationId, requestId }) => serialize(async () => {
        const { conversation } = await find(conversationId);
        const record = await conversation.commit(tx => tx.submissionByRequest(conversation.id, requestId), context);
        if (!record) return DequeueOutcomeSchema.parse({ requestId, outcome: 'not_found' });
        const result = await harness().abortSubmission(record.id, context, conversation.id);
        const outcome = result === 'aborted' ? 'removed' : result;
        changed(conversationId);
        return DequeueOutcomeSchema.parse({ requestId, outcome });
      }),
      fork: ({ conversationId, requestId, title, select }) => serialize(async () => {
        const { entry: source } = await find(conversationId);
        if (source.archived) throw new ModuleError('conversation_archived');
        const suffix = '（分支）';
        const defaultTitle = source.title.length + suffix.length <= 100
          ? `${source.title}${suffix}`
          : `${source.title.slice(0, 100 - suffix.length)}${suffix}`;
        return fork(conversationId, requestId, title ?? defaultTitle, {
          inclusive: true,
          select: select ?? true,
        });
      }),
    }),
    async start() {
      await bootstrap();
      await configureAll();
      models().onChange(async previousThinking => { await configureAll(previousThinking); });
      graph = await harness().watchTaskGraph(context);
      await track(graph.value.tasks);
      graph.start(value => track(value.tasks));
    },
    /**
     * Saved messages that never reached the model go in now, with their images and what the Modules add, and runs
     * resume only now, when every Module whose tools, hooks and contributions they need runs.
     */
    ready() {
      recovery = (async () => {
        for (const prepare of ctx.contributions('conversations.recovery')) await prepare();
        if(stopped||models().readiness()!=='ready')return;
        const kept = await waiting.ids();
        for (const entry of await owned()) {
          const { conversation } = await find(entry.conversationId);
          for (const request of (await ledger(conversation)).requests) {
            if (request.inherited || await submitted(conversation, request.requestId)) continue;
            const images = await waiting.read(request.requestId);
            await conversation.submit({ type: 'input', content: await contentOf(entry, request.requestId, request.message, images, request.files ?? []), requestId: request.requestId, ...(request.mode ? { whenBusy: request.mode } : {}) }, context);
          }
        }
        // Also resubmit any registered child conversation whose first message never reached Pi Durable before a crash.
        for (const childEntry of (await registry()).conversations.filter(item => Boolean(item.parent))) {
          const root=await rootOf(childEntry.nativeId as Conversation['id']);
        if((await roots()).find(entry=>entry.conversationId===root)?.origin==='pulse')continue;
        const childFound = await find(childEntry.conversationId, true).catch(() => undefined);
          if (!childFound) continue;
          for (const request of (await ledger(childFound.conversation)).requests) {
            if (request.inherited || await submitted(childFound.conversation, request.requestId)) continue;
            await childFound.conversation.submit({ type: 'input', content: request.message, requestId: request.requestId }, context);
          }
        }
        // Every message is in; what still waits belonged to one that was never admitted.
        await Promise.all(kept.map(waiting.drop));
        harness().resume();
      })();
      void recovery.catch(error=>console.error('conversation recovery failed',error instanceof Error?error.name:'Error'));
    },
    async stop() {
      stopped = true;
      await recovery;
      await graph?.stop();
      await Promise.all([mutations, creations]);
    },
  };
});
