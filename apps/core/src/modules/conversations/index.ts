import { recordRestartCuts } from './settlement.js';
import { join } from 'node:path';
import type { ModelThinkingLevel } from '@earendil-works/pi-ai';
import {
  type Conversation,
  configure,
  LiveDoc,
  type LiveState,
  type TaskGraph,
  type TaskGraphWatch,
} from '@earendil-works/pi-durable';
import {
  ConversationIdSchema,
  ConversationListSchema,
  type ConversationMetadata,
  ConversationMetadataSchema,
  ConversationTitleSchema,
  type ConversationUpdate,
  conversations,
  DequeueOutcomeSchema,
  ModuleError,
  SubmissionSchema,
  serve,
} from '@wivyn/protocol';
import { BACKGROUND_CONTEXT as context, defineModule } from '../../runtime/module.js';
import { createSerialQueue } from '../../runtime/serial-queue.js';
import { createCompletionGate } from './completion-gate.js';
import { assertForkable, forkConversation, undoneRequestIdsForFork } from './fork.js';
import { storedImages, waitingImages } from './input.js';
import { projectBranches, projectDirectory } from './project.js';
import {
  buildConversationSnapshot,
  buildEvidenceTurns,
  buildSettledRuns,
  entriesOf,
  placedSubmissionsOf,
  readConversationMessages,
  readConversationRequestResult,
  readConversationRequests,
  selectLatestPlacedTurn,
  wasConversationReviewAborted,
} from './projections.js';
import { resolveActiveTurnAttribution } from './provenance.js';
import { projectList } from './projects.js';
import {
  bootstrapRegistry,
  configureAllConversations,
  configureExplorationTools,
  configureConversation,
  recoverPendingAdmissions,
} from './recovery.js';
import {
  Admissions,
  classifyEntries,
  DEFAULT_TITLE,
  type Entry,
  LedgerSchema,
  newEntry,
  Registry,
  RegistrySchema,
  Selection,
} from './registry.js';
import {
  admitInternalReportMessage,
  admitRoutineTriggerMessage,
  reconcileLegacyReportMessage,
  submitConversationMessage,
} from './submit.js';
import { type Request, turnStatus } from './transcript.js';
import type { ConversationsApi, InternalReportMeta, LegacyReportLookup, WorkingActivity } from './types.js';

export type { InputContribution, InputPart } from './input.js';
export type { ConversationMessage } from './transcript.js';
export type {
  ConversationsApi,
  RequestResult,
  RequestToolResult,
  SettledRun,
  SubmissionInput,
  WorkingActivity,
} from './types.js';

/**
 * Conversations: the list, transcripts, turns and message submission. Every conversation is a Pi Durable conversation,
 * listed in the shared Registry document and holding its own Admissions ledger so every turn is accounted for.
 * Admission saves the message in the ledger, then submits it; both are idempotent by request ID, so a submit whose
 * reply was lost is resent unchanged, and start-up resubmits whatever the ledger holds.
 */
export default defineModule(ctx => {
  const projects = projectList(join(ctx.home, 'projects.json'), ctx.now);
  const firstMessage = new Set<(conversationId: string, message: string) => void>();
  const workingListeners = new Set<
    (conversationId: string, working: boolean, activity?: WorkingActivity) => void
  >();
  const runMutation = createSerialQueue();
  const runCreation = createSerialQueue();
  let stopped = false;
  let recovery: Promise<unknown> | undefined;
  let inFlightPreResume: Promise<boolean> | undefined;
  let preResumeSucceeded = false;
  let resolvePreResume!: (ok: boolean) => void;
  const preResumePromise = new Promise<boolean>(resolve => {
    resolvePreResume = resolve;
  });
  let inFlightRecovery: Promise<boolean> | undefined;
  let recoverySucceeded = false;
  let recoveryRetryTimer: ReturnType<typeof setTimeout> | undefined;
  let recoveryRetryDelayMs = 50;
  const recoveryListeners = new Set<() => void>();
  let resolveRecovered!: () => void;
  const recoveredPromise = new Promise<void>(resolve => {
    resolveRecovered = resolve;
  });
  let working = new Set<string>();
  let graph: TaskGraphWatch | undefined;

  const serialize = <T>(
    operation: () => Promise<T>,
    queue: 'mutations' | 'creations' = 'mutations',
  ): Promise<T> => {
    const enqueue = queue === 'mutations' ? runMutation : runCreation;
    return enqueue(() => {
      if (stopped) throw new ModuleError('runtime_unavailable');
      return operation();
    });
  };

  const harness = () => ctx.harness();
  const models = () => ctx.use('models');
  const changed = (conversationId: string) => ctx.emit('changed', { conversationId });
  const registry = async () => RegistrySchema.parse(await harness().snapshot(Registry, context));
  const publicEntry = ({
    nativeId: _nativeId,
    parent: _parent,
    origin: _origin,
    backgroundTaskId: _backgroundTaskId,
    ...entry
  }: Entry) => ConversationMetadataSchema.parse(entry);
  const roots = async () => (await registry()).conversations.filter(entry => !entry.parent);
  const owned = async () => (await roots()).filter(entry => entry.origin !== 'pulse');

  let workspaceCursor = 0;
  const ownerWorkspaceIndices: number[] = [];
  async function ownerWorkspaces(): Promise<ConversationMetadata[]> {
    const index = await harness().snapshot(Registry, context);
    if (!index) throw new Error('missing_conversation_registry');
    // Registry entries are append-only; activity changes only the existing row's fields.
    for (; workspaceCursor < index.conversations.length; workspaceCursor++) {
      const entry = index.conversations[workspaceCursor]!;
      if (!entry.parent && entry.origin !== 'pulse') ownerWorkspaceIndices.push(workspaceCursor);
    }
    return ownerWorkspaceIndices.flatMap(i => {
      const entry = index.conversations[i]!;
      if (entry.parent || entry.origin === 'pulse') return [];
      const {
        nativeId: _nativeId,
        parent: _parent,
        origin: _origin,
        backgroundTaskId: _backgroundTaskId,
        ...metadata
      } = entry;
      return [ConversationMetadataSchema.parse(metadata)];
    });
  }

  async function find(conversationId: string, children = false) {
    const entry = (await registry()).conversations.find(
      item => item.conversationId === conversationId && (children || !item.parent),
    );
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

  function resolveLegacyReport(lookup: LegacyReportLookup): InternalReportMeta | undefined {
    for (const resolve of ctx.contributions('conversations.legacyReport')) {
      const matched = resolve(lookup);
      if (matched) return matched;
    }
    return undefined;
  }

  async function requests(conversation: Conversation): Promise<Request[]> {
    return readConversationRequests(conversation, await ledger(conversation), resolveLegacyReport, { harness: harness() });
  }

  const waiting = waitingImages(() => ctx.directory);
  const attachments = storedImages(() => ctx.directory);

  function requireReady() {
    const readiness = models().readiness();
    if (readiness !== 'ready') {
      throw new ModuleError(readiness === 'unavailable' ? 'runtime_unavailable' : 'agent_not_configured');
    }
  }

  async function rootOf(native: Conversation['id']) {
    const { conversations: entries } = await registry();
    const byId = new Map(entries.map(item => [item.conversationId, item]));
    let entry = entries.find(item => item.nativeId === native);
    while (entry?.parent) entry = byId.get(entry.parent);
    return entry?.conversationId;
  }

  async function track(tasks: TaskGraph['tasks']) {
    const active = Object.values(tasks).filter(task => !task.background);
    if (!active.length && !working.size) return;
    const list = (await registry()).conversations;
    const byId = new Map<string, Entry>(list.map(item => [item.conversationId, item]));
    const byNative = new Map(list.map(item => [item.nativeId, item]));
    const next = new Set<string>();
    for (const task of active) {
      let entry = byNative.get(task.conversationId);
      if (entry?.backgroundTaskId) continue;
      while (entry?.parent) {
        if (entry.backgroundTaskId) {
          entry = undefined;
          break;
        }
        entry = byId.get(entry.parent);
      }
      if (entry?.conversationId) next.add(entry.conversationId);
    }
    const flipped = [...next].filter(id => !working.has(id)).concat([...working].filter(id => !next.has(id)));
    working = next;
    for (const id of flipped) {
      changed(id);
      const origin = byId.get(id)?.origin ?? 'owner';
      for (const listener of workingListeners) listener(id, next.has(id), { origin });
    }
  }

  async function activeTurnOf(native: Conversation['id'], options?: { taskId?: number | undefined }) {
    const { conversations: entries } = await registry();
    const byId = new Map(entries.map(item => [item.conversationId, item]));
    const selfEntry = entries.find(item => item.nativeId === native);
    if (!selfEntry) return undefined;
    let rootEntry: Entry | undefined = selfEntry;
    while (rootEntry?.parent) rootEntry = byId.get(rootEntry.parent);
    if (!rootEntry) return undefined;

    const rootConv = await harness().conversation(rootEntry.nativeId as Conversation['id'], context);
    const storedRoot = rootConv ? await ledger(rootConv) : undefined;
    const allEntries = rootConv ? await entriesOf(rootConv) : [];
    const rootRequests = rootConv && storedRoot
      ? await readConversationRequests(rootConv, storedRoot, resolveLegacyReport, { harness: harness(), entries: allEntries })
      : [];
    const live = rootConv ? ((await harness().snapshot(LiveDoc, rootConv.id, context)) as LiveState | undefined) : undefined;
    const attribution = await resolveActiveTurnAttribution({
      ctx,
      rootOrigin: rootEntry.origin,
      rootConv,
      rootRequests,
      allEntries,
      ledgerRequests: storedRoot?.requests ?? [],
      live,
      isChild: Boolean(selfEntry.parent),
      taskId: options?.taskId,
    });

    return {
      rootConversationId: rootEntry.conversationId,
      ...(selfEntry.parent ? { childConversationId: selfEntry.conversationId } : {}),
      ...(attribution.rootRequestId ? { rootRequestId: attribution.rootRequestId } : {}),
      ...(attribution.origin ? { origin: attribution.origin } : {}),
      ...(attribution.routine ? { routine: attribution.routine } : {}),
      ...(attribution.report ? { report: attribution.report } : {}),
    };
  }

  async function provenanceOf(native: Conversation['id'], taskId?: number) {
    const active = await activeTurnOf(native, taskId !== undefined ? { taskId } : undefined);
    if (!active) return undefined;
    if (active.childConversationId) {
      return {
        provenance: 'delegation' as const,
        rootConversationId: active.rootConversationId,
        childConversationId: active.childConversationId,
        ...(active.rootRequestId ? { rootRequestId: active.rootRequestId } : {}),
      };
    }
    if (!active.rootRequestId || !active.origin) return undefined;
    return {
      provenance: active.origin,
      rootConversationId: active.rootConversationId,
      rootRequestId: active.rootRequestId,
      ...(active.routine ? { routine: active.routine } : {}),
      ...(active.report ? { report: active.report } : {}),
    };
  }

  async function childrenOf(parentConversationId: string): Promise<string[]> {
    const { conversations: entries } = await registry();
    return entries.filter(item => item.parent === parentConversationId).map(item => item.conversationId);
  }

  async function createConversation(
    input: {
      conversationId: string;
      cwd?: string | undefined;
      title?: string | undefined;
    },
    options?: { rejectNonOwner?: boolean },
  ): Promise<ConversationMetadata> {
    const conversationId = ConversationIdSchema.parse(input.conversationId);
    const existing = (await registry()).conversations.find(
      item => item.conversationId === conversationId,
    );
    if (existing) {
      if (options?.rejectNonOwner && (existing.parent || existing.origin === 'pulse')) {
        throw new ModuleError('conversation_identity_conflict');
      }
      return publicEntry(existing);
    }
    const cwd = input.cwd === undefined ? null : await projectDirectory(input.cwd);
    const title =
      input.title !== undefined && input.title.trim().length > 0
        ? ConversationTitleSchema.parse(input.title.trim().slice(0, 100))
        : DEFAULT_TITLE;
    const entry = {
      ...newEntry(conversationId, ctx.now()),
      title,
      project: cwd ? { cwd, branch: null } : null,
    };
    const model = models().modelFor(undefined);
    const thinkingLevel = models().thinkingFor(model) as ModelThinkingLevel;
    await harness().createConversation(
      {
        ownership: { kind: 'ownerless' },
        ...(model ? { agent: { model, thinkingLevel } } : {}),
        init: async (tx, nativeId) => {
          (await tx.doc(Admissions, nativeId)).conversationId = conversationId;
          if (cwd) await configure(tx, nativeId, { cwd });
          const index = await tx.doc(Registry);
          RegistrySchema.parse(index);
          index.conversations.push({ ...entry, nativeId });
        },
      },
      context,
    );
    changed(conversationId);
    return ConversationMetadataSchema.parse(entry);
  }

  async function update(input: ConversationUpdate) {
    const { conversation } = await find(input.conversationId);
    const cwd = input.action === 'project' && input.cwd !== null ? await projectDirectory(input.cwd) : null;
    const entry = await harness().commit(async tx => {
      const index = await tx.doc(Registry);
      RegistrySchema.parse(index);
      const target = index.conversations.find(item => item.conversationId === input.conversationId)!;
      if (input.action === 'rename') {
        target.title = ConversationTitleSchema.parse(input.title);
      } else if (input.action === 'archive') {
        target.archived = input.archived;
      } else {
        for (const request of LedgerSchema.parse(await tx.doc(Admissions, conversation.id)).requests) {
          if (
            !request.inherited &&
            turnStatus(await tx.submissionByRequest(conversation.id, request.requestId)) === 'pending'
          ) {
            throw new ModuleError('conversation_busy');
          }
        }
        target.project = cwd ? { cwd, branch: null } : null;
        await configure(tx, conversation.id, { cwd });
      }
      target.updatedAt = new Date(ctx.now()).toISOString();
      return publicEntry(
        RegistrySchema.parse(index).conversations.find(item => item.conversationId === input.conversationId)!,
      );
    }, context);
    changed(entry.conversationId);
    return entry;
  }

  const forkDeps = {
    ctx,
    registry,
    find,
    ledger,
    requests,
    isWorking: (id: string) => working.has(id),
    configureOne: (conversation: Conversation) => configureConversation(ctx, conversation),
    publicEntry,
    resolveLegacyReport,
    changed,
  };

  function clearRecoveryRetryTimer() {
    if (recoveryRetryTimer !== undefined) {
      clearTimeout(recoveryRetryTimer);
      recoveryRetryTimer = undefined;
    }
  }

  function scheduleRecoveryRetry() {
    if (stopped || recoverySucceeded || recoveryRetryTimer !== undefined) return;
    const delay = recoveryRetryDelayMs;
    recoveryRetryDelayMs = Math.min(recoveryRetryDelayMs * 2, 5_000);
    recoveryRetryTimer = setTimeout(() => {
      recoveryRetryTimer = undefined;
      if (stopped || recoverySucceeded) return;
      if (preResumeSucceeded && models().readiness() !== 'ready') return;
      void ensureRecovered();
    }, delay);
    recoveryRetryTimer.unref?.();
  }

  function ensurePreResume(): Promise<boolean> {
    if (preResumeSucceeded) return Promise.resolve(true);
    if (stopped) return Promise.resolve(false);
    if (inFlightPreResume) return inFlightPreResume;
    const run = (async () => {
      try {
        for (const prepare of ctx.contributions('conversations.preResume')) {
          if (stopped) return false;
          await prepare();
        }
        if (stopped) return false;
        preResumeSucceeded = true;
        resolvePreResume(true);
        return true;
      } catch (error) {
        if (!stopped) {
          console.error(
            'conversation pre-resume barrier failed',
            error instanceof Error ? error.name : 'Error',
          );
          scheduleRecoveryRetry();
        }
        return false;
      } finally {
        inFlightPreResume = undefined;
      }
    })();
    inFlightPreResume = run;
    return run;
  }

  function ensureRecovered(): Promise<boolean> {
    if (recoverySucceeded) return Promise.resolve(true);
    if (stopped) return Promise.resolve(false);
    if (inFlightRecovery) return inFlightRecovery;
    const run = (async () => {
      try {
        const preResumeOk = await ensurePreResume();
        if (!preResumeOk || stopped) return false;
        const resumed = await recoverPendingAdmissions(lifecycleDeps);
        if (resumed) {
          recoverySucceeded = true;
          recoveryRetryDelayMs = 50;
          clearRecoveryRetryTimer();
          for (const listener of recoveryListeners) listener();
        }
        return resumed;
      } catch (error) {
        if (!stopped) {
          console.error('conversation recovery failed', error instanceof Error ? error.name : 'Error');
          if (!preResumeSucceeded || models().readiness() === 'ready') scheduleRecoveryRetry();
        }
        return false;
      } finally {
        inFlightRecovery = undefined;
      }
    })();
    inFlightRecovery = run;
    return run;
  }

  async function waitForRecovery(): Promise<void> {
    await recoveredPromise;
    if (stopped) throw new ModuleError('runtime_unavailable');
    if (!recoverySucceeded) {
      const ok = await ensureRecovered();
      if (!ok) throw new ModuleError('runtime_unavailable');
    }
  }

  const submitDeps = {
    ctx,
    requireReady,
    find,
    ledger,
    waiting,
    attachments,
    waitForRecovery,
    resolveLegacyReport,
    changed,
    workingListeners,
    firstMessageListeners: firstMessage,
  };

  const lifecycleDeps = {
    ctx,
    registry,
    roots,
    owned,
    find,
    ledger,
    rootOf,
    waiting,
    isStopped: () => stopped,
  };

  const completionGate = createCompletionGate({ ctx, registry, ledger, requests });

  return {
    name: 'conversations',
    description: 'Conversations, their messages and transcripts.',
    tasks: completionGate.tasks,
    hooks: completionGate.hooks,
    api: {
      resolve: async conversationId => (await find(conversationId, true)).conversation,
      idOf: async native =>
        (await registry()).conversations.find(entry => entry.nativeId === native)?.conversationId,
      createdAtOf: async native => {
        const created = (await registry()).conversations.find(entry => entry.nativeId === native)?.createdAt;
        return created ? Date.parse(created) : undefined;
      },
      exploration: input =>
        serialize(async () => {
          const existing = (await registry()).conversations.find(
            row => row.conversationId === input.conversationId,
          );
          if (existing) {
            if (existing.origin !== 'pulse') throw new Error('exploration_identity_conflict');
            return (await find(input.conversationId)).conversation;
          }
          const cwd = await projectDirectory(input.cwd);
          const model = models().modelFor(undefined);
          const thinkingLevel = models().thinkingFor(model) as ModelThinkingLevel;
          return harness().createConversation(
            {
              ownership: { kind: 'ownerless' },
              ...(model ? { agent: { model, thinkingLevel } } : {}),
              init: async (tx, nativeId) => {
                (await tx.doc(Admissions, nativeId)).conversationId = input.conversationId;
                await configure(tx, nativeId, { cwd });
                await configureExplorationTools(tx, nativeId);
                (await tx.doc(Registry)).conversations.push({
                  ...newEntry(input.conversationId, ctx.now()),
                  title: ConversationTitleSchema.parse(input.title.slice(0, 100)),
                  project: { cwd, branch: null },
                  origin: 'pulse',
                  nativeId,
                });
              },
            },
            context,
          );
        }, 'creations'),
      async appendExploration({ conversationId, requestId, message }) {
        await waitForRecovery();
        const { entry, conversation } = await find(conversationId);
        if (entry.origin !== 'pulse') throw new Error('not_exploration');
        await conversation.commit(async tx => {
          const doc = await tx.doc(Admissions, conversation.id);
          if (!doc.requests.some(row => row.requestId === requestId)) {
            doc.requests.push({ requestId, message, origin: 'pulse', admittedAt: ctx.now() });
          }
        }, context);
        return conversation.submit({ type: 'input', content: message, requestId }, context);
      },
      rootOf,
      activeTurnOf,
      provenanceOf,
      childrenOf,
      list: async () => (await owned()).map(publicEntry),
      create: input => serialize(() => createConversation(input, { rejectNonOwner: true }), 'creations'),
      submit: input => serialize(() => submitConversationMessage(submitDeps, SubmissionSchema.parse(input))),
      admitInternalReport: input => serialize(() => admitInternalReportMessage(submitDeps, input)),
      admitRoutineTrigger: input => serialize(() => admitRoutineTriggerMessage(submitDeps, input)),
      async feedbackRecords(conversationId) {
        const { conversation, entry } = await find(conversationId, true);
        const [entries, admitted, live] = await Promise.all([
          entriesOf(conversation),
          requests(conversation),
          harness().snapshot(LiveDoc, conversation.id, context),
        ]);
        const placedSubmissions = await placedSubmissionsOf(ctx, conversation, entries);
        return classifyEntries(entries, {
          requests: admitted,
          live: live as LiveState | undefined,
          placedSubmissions,
          isChild: Boolean(entry.parent),
        }).feedbackRecords;
      },
      async classifyNativeConversation(nativeId) {
        const conversation = await harness().conversation(nativeId, context);
        if (!conversation) return undefined;
        const [allEntries, admitted, live, reg] = await Promise.all([
          entriesOf(conversation),
          requests(conversation),
          harness().snapshot(LiveDoc, conversation.id, context),
          registry(),
        ]);
        const regEntry = reg.conversations.find(item => item.nativeId === nativeId);
        const placedSubmissions = await placedSubmissionsOf(ctx, conversation, allEntries);
        const classification = classifyEntries(allEntries, {
          requests: admitted,
          live: live as LiveState | undefined,
          placedSubmissions,
          isChild: Boolean(regEntry?.parent),
        });
        return { classification, allEntries };
      },
      async wasReviewAborted(conversationId, requestId) {
        const { conversation, entry } = await find(conversationId, true);
        const [entries, admitted, live] = await Promise.all([
          entriesOf(conversation),
          requests(conversation),
          harness().snapshot(LiveDoc, conversation.id, context),
        ]);
        return wasConversationReviewAborted({
          ctx,
          conversation,
          entries,
          admitted,
          live: live as LiveState | undefined,
          requestId,
          isChild: Boolean(entry.parent),
        });
      },
      async completionEvidence(conversationId, requestId) {
        return completionGate.completionEvidence((await find(conversationId, true)).conversation, requestId);
      },
      async latestPlacedTurn(conversationId) {
        return selectLatestPlacedTurn(await requests((await find(conversationId, true)).conversation));
      },
      reconcileLegacyReport: async input => {
        const upgraded = await reconcileLegacyReportMessage({ ...submitDeps, owned }, input);
        if (upgraded.length > 0 && ctx.has('memory')) {
          for (const conversationId of upgraded) {
            await ctx.use('memory').invalidateSearchIndex(conversationId);
          }
        }
        return upgraded;
      },
      async findBackgroundChild(backgroundTaskId) {
        const entry = (await registry()).conversations.find(
          item => item.backgroundTaskId === backgroundTaskId,
        );
        if (!entry) return undefined;
        return {
          nativeId: entry.nativeId as Conversation['id'],
          conversationId: entry.conversationId,
        };
      },
      waitForPreResume: () => preResumePromise,
      ensurePreResume,
      recovered: () => recoveredPromise,
      ensureRecovered,
      onRecovered: listener => {
        recoveryListeners.add(listener);
        return () => recoveryListeners.delete(listener);
      },
      async submission(conversationId, requestId) {
        const { conversation } = await find(conversationId, true);
        const record = await conversation.commit(
          tx => tx.submissionByRequest(conversation.id, requestId),
          context,
        );
        if (!record) return undefined;
        return harness().submission(record.id, context);
      },
      async requestResult(conversationId, requestId) {
        const { conversation, entry } = await find(conversationId, true);
        const [stored, admitted, live] = await Promise.all([
          ledger(conversation),
          requests(conversation),
          harness().snapshot(LiveDoc, conversation.id, context),
        ]);
        if (!admitted.some(request => request.requestId === requestId)) {
          throw new ModuleError('unknown_request');
        }
        return readConversationRequestResult({
          conversation,
          stored,
          admitted,
          live: live as LiveState | undefined,
          requestId,
          placedSubmissions: entries => placedSubmissionsOf(ctx, conversation, entries),
          isChild: Boolean(entry.parent),
        });
      },
      projectDirectories: async () => projects.directories((await owned()).map(publicEntry)),
      workspaces: async () =>
        (await roots()).map(entry => ({
          ...publicEntry(entry),
          ...(entry.origin ? { origin: entry.origin } : {}),
        })),
      ownerWorkspaces,
      async messages(conversationId, after) {
        const { conversation, entry } = await find(conversationId, true);
        return readConversationMessages({
          conversation,
          admitted: () => requests(conversation),
          live: async () => (await harness().snapshot(LiveDoc, conversation.id, context)) as LiveState | undefined,
          placedSubmissions: entries => placedSubmissionsOf(ctx, conversation, entries),
          isChild: Boolean(entry.parent),
          after,
        });
      },
      ids: async (tx, options) =>
        (tx ? RegistrySchema.parse(await tx.doc(Registry)) : await registry()).conversations
          .filter(entry => !entry.parent && (options?.includeExploration || entry.origin !== 'pulse'))
          .map(entry => entry.conversationId),
      requestIds: async conversationId =>
        (await ledger((await find(conversationId, true)).conversation)).requests.map(r => r.requestId),
      turns: async conversationId =>
        (await requests((await find(conversationId, true)).conversation)).map(
          ({ requestId, message, images, files, status, entry, source, provenance }) => ({
            requestId,
            message,
            ...(images ? { images } : {}),
            ...(files?.length ? { files } : {}),
            status,
            placed: entry !== undefined,
            ...(source ? { source } : {}),
            ...(provenance ? { provenance } : {}),
          }),
        ),
      async evidenceTurns(conversationId) {
        const { conversation, entry } = await find(conversationId, true);
        const [entries, admitted, stored, live] = await Promise.all([
          entriesOf(conversation),
          requests(conversation),
          ledger(conversation),
          harness().snapshot(LiveDoc, conversation.id, context),
        ]);
        const placedSubmissions = await placedSubmissionsOf(ctx, conversation, entries);
        return buildEvidenceTurns(
          entries,
          admitted,
          stored,
          live as LiveState | undefined,
          placedSubmissions,
          Boolean(entry.parent),
        );
      },
      async isOwnerRequest(conversationId, requestId) {
        const {conversation, entry} = await find(conversationId, true);
        if (entry.parent || entry.origin === 'pulse') return false;
        const row = (await ledger(conversation)).requests.find(item => item.requestId === requestId);
        return !!row && !row.origin && !row.routine && !row.report;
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
        const [entries, admitted, stored, live] = await Promise.all([
          entriesOf(conversation),
          requests(conversation),
          ledger(conversation),
          harness().snapshot(LiveDoc, conversation.id, context),
        ]);
        const placedSubmissions = await placedSubmissionsOf(ctx, conversation, entries);
        return buildSettledRuns(
          entries,
          admitted,
          stored,
          live as LiveState | undefined,
          placedSubmissions,
          entry.origin,
        );
      },
      assertForkable: (conversationId, requestId) => assertForkable(forkDeps, conversationId, requestId),
      undoneRequestIds: (conversationId, requestId) =>
        undoneRequestIdsForFork(forkDeps, conversationId, requestId),
      fork: (conversationId, requestId, title) =>
        serialize(() => forkConversation(forkDeps, conversationId, requestId, title)),
      withMutationLock: operation => serialize(operation),
      forkUnlocked: ({ conversationId, requestId, title, forkConversationId, select }) =>
        forkConversation(forkDeps, conversationId, requestId, title, { forkConversationId, select }),
      isWorking: conversationId => working.has(conversationId),
      async child(tx, native, { parent, title, requestId, message, backgroundTaskId }) {
        const index = await tx.doc(Registry);
        RegistrySchema.parse(index);
        const existing = index.conversations.find(entry => entry.nativeId === native);
        if (existing) return existing.conversationId;
        if (!index.conversations.some(entry => entry.conversationId === parent)) {
          throw new ModuleError('unknown_conversation');
        }
        const doc = await tx.doc(Admissions, native);
        doc.requests.push({ requestId, message });
        const { conversationId } = LedgerSchema.parse(doc);
        index.conversations.push({
          ...newEntry(conversationId, ctx.now()),
          title: ConversationTitleSchema.parse(title),
          nativeId: native,
          parent,
          ...(backgroundTaskId ? { backgroundTaskId } : {}),
        });
        return conversationId;
      },
      nameIfUntitled: (conversationId, title) =>
        serialize(async () => {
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
      onFirstMessage: listener => {
        firstMessage.add(listener);
        return () => firstMessage.delete(listener);
      },
      onWorking: listener => {
        workingListeners.add(listener);
        return () => workingListeners.delete(listener);
      },
    } satisfies ConversationsApi,
    methods: serve(conversations, {
      list: () =>
        serialize(async () => {
          const entries = await owned();
          const selected = (await harness().snapshot(Selection, context))?.conversationId;
          const publicEntries = entries.map(publicEntry);
          const branches = await projectBranches(
            publicEntries.flatMap(entry => (entry.project ? [entry.project.cwd] : [])),
          );
          return ConversationListSchema.parse({
            conversations: publicEntries.map(entry => ({
              ...entry,
              project: entry.project
                ? { cwd: entry.project.cwd, branch: branches.get(entry.project.cwd) ?? null }
                : null,
            })),
            projects: await projects.list(publicEntries),
            selectedConversationId: entries.some(entry => entry.conversationId === selected) ? selected : null,
            working: entries.filter(entry => working.has(entry.conversationId)).map(entry => entry.conversationId),
          });
        }),
      project: input =>
        serialize(async () => {
          const result = await projects.update(input, (await owned()).map(publicEntry));
          ctx.emit('projectsChanged', {});
          return result;
        }),
      select: ({ conversationId }) =>
        serialize(async () => {
          await find(conversationId);
          await harness().commit(async tx => {
            (await tx.doc(Selection)).conversationId = conversationId;
          }, context);
          return null;
        }),
      create: ({ conversationId, cwd: requestedCwd }) =>
        serialize(() => createConversation({ conversationId, cwd: requestedCwd }), 'creations'),
      update: input => serialize(() => update(input)),
      snapshot: async ({ conversationId, page }) => {
        const { conversation, entry } = await find(conversationId, true);
        const [stored, admitted] = await Promise.all([ledger(conversation), requests(conversation)]);
        return buildConversationSnapshot({
          conversationId,
          conversation,
          stored,
          admitted,
          page,
          readiness: models().readiness(),
          now: ctx.now(),
          tool: ctx.tool,
          attachments,
          resolveLegacyReport,
          placedSubmissions: entries => placedSubmissionsOf(ctx, conversation, entries),
          isChild: Boolean(entry.parent),
        });
      },
      submit: input => serialize(() => submitConversationMessage(submitDeps, input)),
      async cancel({ conversationId, requestId }) {
        requireReady();
        const { conversation } = await find(conversationId);
        const status = async () => {
          const request = (await requests(conversation)).find(item => item.requestId === requestId);
          if (!request) throw new ModuleError('unknown_request');
          return request.status;
        };
        if ((await status()) === 'pending') {
          await waitForRecovery();
          const childIds = (await registry()).conversations
            .filter(item => item.parent === conversationId && !item.backgroundTaskId)
            .map(item => item.conversationId);
          await Promise.all([
            conversation.abort(context),
            ...childIds.map(async childId => {
              const childConv = await find(childId, true).then(
                found => found.conversation,
                () => undefined,
              );
              await childConv?.abort(context).catch(() => {});
            }),
          ]);
        }
        return { requestId, outcome: { status: await status() } };
      },
      dequeue: ({ conversationId, requestId }) =>
        serialize(async () => {
          const { conversation } = await find(conversationId);
          const admittedRow = (await ledger(conversation)).requests.find(
            item => item.requestId === requestId,
          );
          const isLegacyReport =
            admittedRow !== undefined &&
            admittedRow.origin === undefined &&
            admittedRow.report === undefined &&
            resolveLegacyReport({
              conversationId,
              requestId: admittedRow.requestId,
              message: admittedRow.message,
              images: admittedRow.images,
              files: admittedRow.files,
              mode: admittedRow.mode,
              inherited: Boolean(admittedRow.inherited),
            }) !== undefined;
          if (admittedRow?.origin === 'backgroundTask' || isLegacyReport) {
            throw new ModuleError('cannot_dequeue_report');
          }
          const record = await conversation.commit(
            tx => tx.submissionByRequest(conversation.id, requestId),
            context,
          );
          if (!record) return DequeueOutcomeSchema.parse({ requestId, outcome: 'not_found' });
          const result = await harness().abortSubmission(record.id, context, conversation.id);
          const outcome = result === 'aborted' ? 'removed' : result;
          changed(conversationId);
          return DequeueOutcomeSchema.parse({ requestId, outcome });
        }),
      fork: ({ conversationId, requestId, title, select }) =>
        serialize(async () => {
          const { entry: source } = await find(conversationId);
          if (source.archived) throw new ModuleError('conversation_archived');
          const suffix = '（分支）';
          const defaultTitle =
            source.title.length + suffix.length <= 100
              ? `${source.title}${suffix}`
              : `${source.title.slice(0, 100 - suffix.length)}${suffix}`;
          return forkConversation(forkDeps, conversationId, requestId, title ?? defaultTitle, {
            inclusive: true,
            select: select ?? true,
          });
        }),
    }),
    async start() {
      await recordRestartCuts(ctx);
      await bootstrapRegistry(ctx);
      await configureAllConversations(lifecycleDeps);
      models().onChange(async previousThinking => {
        await configureAllConversations(lifecycleDeps, previousThinking);
        if (!stopped && !recoverySucceeded && models().readiness() === 'ready') {
          await ensureRecovered();
        }
      });
      graph = await harness().watchTaskGraph(context);
      await track(graph.value.tasks);
      graph.start(async call => {
        if (call.kind === 'value') return track(call.value.tasks);
        if (!stopped) console.error('conversation task graph watch failed');
      });
    },
    ready() {
      recovery = ensureRecovered().finally(() => {
        resolveRecovered();
      });
    },
    async stop() {
      stopped = true;
      clearRecoveryRetryTimer();
      resolvePreResume(false);
      await inFlightPreResume;
      await recovery;
      await inFlightRecovery;
      resolveRecovered();
      await graph?.stop();
      await Promise.all([runMutation(() => Promise.resolve()), runCreation(() => Promise.resolve())]);
    },
  };
});
