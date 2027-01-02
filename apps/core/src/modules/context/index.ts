import { realpath } from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import { join, resolve } from 'node:path';
import {
  GenerationTask,
  type AgentState,
  type ContextView,
  type ConversationId,
  type EntryRecord,
  type GenerationHooks,
} from '@earendil-works/pi-durable';
import type { ContextEngineeringMetrics } from '@wivyn/protocol';
import {
  extractFileOps,
  extractRecentFilePaths,
  hasCompactionFileTags,
} from '../../runtime/context-files.js';
import { localDay } from '../../runtime/local-day.js';
import {
  BACKGROUND_CONTEXT,
  defineDoc,
  defineModule,
  hook,
  promptFile,
  section,
} from '../../runtime/module.js';
import {
  countSpillFiles,
  dataDirectoryFromModuleDir,
  extractTrustedBashSpillPaths,
  resolveAllowedSpillDirs,
  scheduleSpillCleanup,
} from '../../runtime/tool-output.js';
import {
  computeContextThresholds,
  resolveEffectiveCompactionPolicy,
  shapeRequestMessages,
  type ClearingProjectionHint,
  type ContextPolicyOverride,
  type ContextThresholds,
  type PinnedWorkingState,
} from './policy.js';
import { promptConstants } from './prompts.js';
import type { WorkingStateInput, WorkingStateProcess, WorkingStateTask } from './working-state.js';

export type ContextInspectionPreloaded = {
  readonly entries?: readonly EntryRecord[] | undefined;
  readonly agent?: Pick<AgentState, 'model' | 'compaction'> | undefined;
};

export type ContextApi = {
  /** Inspect M9 context engineering diagnostics for `conversationId` (projected clearing, spills, working state, occupancy). */
  inspectConversation(
    conversationId: string,
    preloaded?: ContextInspectionPreloaded,
  ): Promise<ContextEngineeringMetrics>;
  /** Override context policy thresholds in-memory (intended for deterministic tests and offline evals). */
  setPolicyOverride(override: ContextPolicyOverride | null): void;
  /** Current in-memory policy override, if any. */
  getPolicyOverride(): ContextPolicyOverride | null;
};

declare module '../../runtime/module.js' {
  interface ModuleApis {
    context: ContextApi;
  }
}

/** Each injected file is cut here, so one runaway file cannot crowd out the conversation. */
const FILE_LIMIT = 20_000;
const MAX_CACHE_ENTRIES = 64;
const REVERSE_SCAN_PAGE_SIZE = 100;
const MAX_REVERSE_SCAN_PAGES = 6;
const CHILD_FIRST_USER_PAGE_SIZE = 20;
const MAX_CLEARING_PROJECTIONS = 64;

type ClearingDocState = {
  compactionHeadId: number;
  clearedKeys: string[];
  projections: Array<{
    assistantIndex: number;
    clearedKeys: string[];
  }>;
  /** Pinned rendered `<working-state>` reminder for `compactionHeadId` (keeps post-compaction prefix byte-stable). */
  workingState: {
    compactionHeadId: number;
    text: string | null;
  } | null;
};

/**
 * Rewindable, forkable per-conversation record of monotonic clearing decisions and the exact
 * projections that produced each post-compaction assistant message's reported provider usage.
 * Survives Core restarts with zero new SQLite databases.
 */
const ContextClearingDoc = defineDoc<ClearingDocState>({
  kind: 'wivyn.context-clearing',
  version: 1,
  scope: 'conversation',
  history: 'rewindable',
  fork: 'asOf',
  initial: () => ({ compactionHeadId: 0, clearedKeys: [], projections: [], workingState: null }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 50,
});

function clearingHintFromDoc(
  doc: ClearingDocState | undefined,
  compactionHeadId: number,
): ClearingProjectionHint | undefined {
  if (!doc || doc.compactionHeadId !== compactionHeadId) return undefined;
  if (doc.clearedKeys.length === 0 && doc.projections.length === 0) return undefined;
  const byAssistant = new Map<number, readonly string[]>();
  for (const proj of doc.projections) {
    byAssistant.set(proj.assistantIndex, proj.clearedKeys);
  }
  return {
    pinnedClearedKeys: doc.clearedKeys,
    clearedKeysByAssistantIndex: byAssistant,
  };
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

async function sameDirectory(a: string, b: string): Promise<boolean> {
  const [ra, rb] = await Promise.all([
    realpath(a).catch(() => resolve(a)),
    realpath(b).catch(() => resolve(b)),
  ]);
  return ra === rb;
}

type EntriesCursor = Parameters<NonNullable<Parameters<GenerationHooks['beforeRequest']>[1]['entries']>>[2];
type EntriesPage = {
  readonly items: readonly EntryRecord[];
  readonly next?: EntriesCursor;
};
type EntriesReader = (
  options: { readonly order: 'ascending' | 'descending' },
  limit: number,
  cursor: EntriesCursor,
) => Promise<EntriesPage>;

function setBoundedCache<K, V>(cache: Map<K, V>, key: K, value: V): void {
  if (cache.has(key)) cache.delete(key);
  else if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

function reportContextDiagnostic(stage: string, error: unknown): void {
  const raw = error instanceof Error ? `${error.name}: ${error.message}` : String(error ?? 'unknown error');
  const sanitized = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
  try {
    process.stderr.write(`[wivyn:context] ${stage} failed: ${sanitized}\n`);
  } catch {
    // Never let stderr errors affect provider requests.
  }
}

function messageTextOf(entry: EntryRecord): string {
  const parts: string[] = [];
  for (const msg of entry.model ?? []) {
    if (msg.role !== 'user') continue;
    if (typeof msg.content === 'string') {
      parts.push(msg.content);
    } else {
      for (const block of msg.content) {
        if (block.type === 'text') parts.push(block.text);
      }
    }
  }
  return parts.join('\n').trim();
}

/**
 * Counts assistant messages contributed by entries at or before the active compaction head
 * (`entry.id <= view.head.id`). Matches Pi Durable's `estimateContext` boundary rule so
 * pre-compaction provider usage is never reused after compaction.
 */
function countPreCompactionAssistants(
  view: Pick<ContextView, 'head' | 'entries' | 'contributions'>,
): number {
  const after = view.head?.id;
  if (after === undefined) return 0;
  let count = 0;
  for (let i = 0; i < view.entries.length; i++) {
    if (view.entries[i]!.id > after) continue;
    for (const msg of view.contributions[i] ?? []) {
      if (msg.role === 'assistant') count++;
    }
  }
  return count;
}

async function readBoundedReverseEntriesBefore(
  readEntries: EntriesReader,
  beforeEntryId: number,
): Promise<EntryRecord[]> {
  const collected: EntryRecord[] = [];
  let cursor: EntriesCursor;
  for (let pageIdx = 0; pageIdx < MAX_REVERSE_SCAN_PAGES; pageIdx++) {
    const page = await readEntries({ order: 'descending' }, REVERSE_SCAN_PAGE_SIZE, cursor);
    let hitTaggedCompaction = false;
    for (const entry of page.items) {
      if (Number(entry.id) >= beforeEntryId) continue;
      collected.push(entry);
      if (hasCompactionFileTags(entry)) {
        hitTaggedCompaction = true;
        break;
      }
    }
    if (hitTaggedCompaction || !page.next) break;
    cursor = page.next;
  }
  return collected.reverse();
}

/**
 * Context: who Wivyn is, where it runs, and M9 Core-owned context engineering policy
 * (post-compaction working-state re-surfacing and threshold-gated restorable tool-result clearing). Sections render before each request but only changed text is sent
 * again, keeping provider prompt caches warm.
 */
export default defineModule(ctx => {
  const { home, now } = ctx;
  const dataDir = () => ctx.dataDirectory ?? dataDirectoryFromModuleDir(ctx.directory);
  let policyOverride: ContextPolicyOverride | null = null;
  /** Memoized pre-compaction file lists keyed by `${nativeId}:${compactionEntryId}` when a compaction lacks file tags. */
  const priorFileOpsCache = new Map<string, readonly string[]>();
  /** Memoized first user entry (`{ id, text }`) per child conversation ID so child delegation lookup never scans full history. */
  const childDelegationCache = new Map<ConversationId, { readonly id: number; readonly text: string } | null>();

  // Ground and environment must cross the date boundary in the same prepared prompt.
  const clocks = new WeakMap<object, number>();
  const promptNow = (input: object) => {
    let at = clocks.get(input);
    if (at === undefined) {
      at = now();
      clocks.set(input, at);
    }
    return at;
  };

  async function resolveThresholds(
    modelRef: { readonly provider: string; readonly modelId: string } | undefined,
    conversationCompaction: Parameters<typeof resolveEffectiveCompactionPolicy>[3],
    modelsRegistry?: { getModel(provider: string, modelId: string): { contextWindow: number } | undefined },
  ): Promise<ContextThresholds | null> {
    const resolvedModel =
      modelRef && modelsRegistry
        ? modelsRegistry.getModel(modelRef.provider, modelRef.modelId)
        : undefined;
    const contextWindow =
      resolvedModel?.contextWindow ??
      (ctx.has('models') ? (ctx.use('models').contextWindowFor(modelRef) ?? undefined) : undefined);
    if (!contextWindow || contextWindow <= 0) return null;
    const modelKey = modelRef ? `${modelRef.provider}/${modelRef.modelId}` : undefined;
    const policy = resolveEffectiveCompactionPolicy(
      contextWindow,
      modelKey,
      ctx.harnessSettings?.()?.compaction,
      conversationCompaction,
    );
    return computeContextThresholds(contextWindow, policy, policyOverride);
  }

  async function resolveRecentFilesForCompaction(
    nativeId: ConversationId,
    view: ContextView,
    readEntries: EntriesReader,
    preloadedEntries?: readonly EntryRecord[],
  ): Promise<readonly string[]> {
    // Fast path: when the compaction head already carries M9 <read-files>/<modified-files> tags,
    // `view.entries` contains both the carried files and all retained/post-compaction operations.
    if (hasCompactionFileTags(view.head)) {
      return extractRecentFilePaths(view.entries, 5);
    }
    if (preloadedEntries) {
      return extractRecentFilePaths(preloadedEntries, 5);
    }
    const compactionEntryId = Number(view.head!.id);
    const cacheKey = `${nativeId}:${compactionEntryId}`;
    let priorFiles = priorFileOpsCache.get(cacheKey);
    if (priorFiles === undefined) {
      const priorEntries = await readBoundedReverseEntriesBefore(readEntries, compactionEntryId);
      priorFiles = extractFileOps(priorEntries).recentFiles.slice(0, 5);
      setBoundedCache(priorFileOpsCache, cacheKey, priorFiles);
    }
    const activeFiles = extractRecentFilePaths(view.entries, 5);
    const merged: string[] = [];
    const seen = new Set<string>();
    for (const path of [...activeFiles, ...priorFiles]) {
      if (seen.has(path)) continue;
      seen.add(path);
      merged.push(path);
      if (merged.length >= 5) break;
    }
    return merged;
  }

  async function resolveChildFirstUser(
    nativeId: ConversationId,
    readEntries: EntriesReader,
    preloadedEntries?: readonly EntryRecord[],
  ): Promise<{ readonly id: number; readonly text: string } | null> {
    if (childDelegationCache.has(nativeId)) {
      return childDelegationCache.get(nativeId) ?? null;
    }
    const candidates = preloadedEntries
      ? preloadedEntries
      : (await readEntries({ order: 'ascending' }, CHILD_FIRST_USER_PAGE_SIZE, undefined)).items;
    const firstUser = candidates.find(entry => entry.kind === 'pi.user' && messageTextOf(entry).length > 0);
    const result = firstUser ? { id: Number(firstUser.id), text: messageTextOf(firstUser) } : null;
    setBoundedCache(childDelegationCache, nativeId, result);
    return result;
  }

  async function buildWorkingState(params: {
    readonly nativeId: ConversationId;
    readonly publicId: string | undefined;
    readonly isChild: boolean;
    readonly view: ContextView;
    readonly readEntries: EntriesReader;
    readonly preloadedEntries?: readonly EntryRecord[] | undefined;
  }): Promise<WorkingStateInput | undefined> {
    const { nativeId, publicId, isChild, view, readEntries, preloadedEntries } = params;
    if (view.head?.kind !== 'pi.compaction') return undefined;
    const compactionEntryId = Number(view.head.id);
    const firstKept = view.head.head !== undefined ? Number(view.head.head) : compactionEntryId;

    const conversations = ctx.has('conversations') ? ctx.use('conversations') : undefined;

    const todos = ctx.has('todo')
      ? await ctx.use('todo').read(nativeId).catch(err => {
          reportContextDiagnostic('workingState.todo', err);
          return [];
        })
      : [];

    let tasks: WorkingStateTask[] = [];
    let totalTasks = 0;
    if (ctx.has('task') && publicId && !isChild) {
      const open = ctx.use('task').listOpenTasks(publicId, { limit: 100 });
      totalTasks = open.total;
      tasks = open.tasks.map(row => ({
        id: row.agentPath,
        status: row.status,
        description: row.description,
      }));
    }

    const processes: WorkingStateProcess[] =
      ctx.has('processes') && publicId
        ? [...ctx.use('processes').listRunning(publicId, { isChild })]
        : [];

    const recentFiles = await resolveRecentFilesForCompaction(
      nativeId,
      view,
      readEntries,
      preloadedEntries,
    );

    const keptEntryIds = new Set<number>(
      view.entries.filter(entry => entry.id !== view.head?.id).map(entry => Number(entry.id)),
    );

    let originalDelegation: string | null = null;
    if (isChild) {
      // Risk 3: Under full history fork, the first `pi.user` entry belongs to the parent's history.
      // Read the child's persisted delegated task identity directly instead of scanning for first `pi.user`.
      const delegation = ctx.has('task')
        ? await ctx.use('task').getChildDelegation(nativeId).catch(err => {
            reportContextDiagnostic('workingState.childDelegation', err);
            return undefined;
          })
        : undefined;
      if (delegation?.delegatedTask.trim()) {
        const delegatedEntryId =
          conversations && publicId
            ? await conversations
                .requestEntry(publicId, delegation.delegatedRequestId)
                .catch(() => undefined)
            : undefined;
        if (
          delegatedEntryId === undefined ||
          (delegatedEntryId < firstKept && !keptEntryIds.has(delegatedEntryId))
        ) {
          originalDelegation = delegation.delegatedTask.trim();
        }
      } else {
        const firstUser = await resolveChildFirstUser(nativeId, readEntries, preloadedEntries);
        if (firstUser && firstUser.id < firstKept && !keptEntryIds.has(firstUser.id)) {
          if (firstUser.text) {
            originalDelegation = firstUser.text;
          }
        }
      }
    } else if (conversations && publicId) {
      // M1 & M4: Resolve the executing run's placed inputs in one bounded lookup (zero full-history scans),
      // separating the original active delegation (`originalInput`) from any later placed steer (`latestInput`)
      // and strictly excluding unplaced queued follow-ups and non-owner origins.
      const runInputs = await conversations.activeRunInputs(nativeId).catch(err => {
        reportContextDiagnostic('workingState.activeRunInputs', err);
        return undefined;
      });
      const original = runInputs?.originalInput;
      if (
        runInputs?.rootOrigin === 'owner' &&
        original &&
        original.origin === 'owner' &&
        original.entryId < firstKept &&
        !keptEntryIds.has(original.entryId)
      ) {
        const text = original.message.trim();
        if (text.length > 0) {
          originalDelegation = text;
        }
      }
    }

    return {
      compactionEntryId,
      todos,
      tasks,
      totalTaskCount: totalTasks,
      processes,
      recentFiles,
      originalDelegation,
    };
  }

  const beforeRequest: GenerationHooks['beforeRequest'] = async (request, api, callCtx) => {
    let conv: Awaited<ReturnType<ReturnType<typeof ctx.harness>['conversation']>>;
    let agent: Pick<AgentState, 'model' | 'compaction'>;
    let view: ContextView;
    let clearingDoc: ClearingDocState | undefined;
    try {
      conv = await ctx.harness().conversation(api.conversationId, callCtx);
      if (!conv) return undefined;
      [agent, view, clearingDoc] = await Promise.all([
        api.agent(callCtx),
        conv.context(callCtx),
        api.snapshot(ContextClearingDoc, api.conversationId, callCtx).catch(err => {
          reportContextDiagnostic('beforeRequest.clearingDoc', err);
          return undefined;
        }),
      ]);
    } catch (err) {
      reportContextDiagnostic('beforeRequest.loadView', err);
      return undefined;
    }

    let publicId: string | undefined;
    let isChild = false;
    if (ctx.has('conversations')) {
      try {
        const conversations = ctx.use('conversations');
        const [resolvedPublicId, rootId] = await Promise.all([
          conversations.idOf(api.conversationId),
          conversations.rootOf(api.conversationId),
        ]);
        publicId = resolvedPublicId;
        isChild = Boolean(publicId && rootId && publicId !== rootId);
      } catch (err) {
        reportContextDiagnostic('beforeRequest.resolveIdentity', err);
      }
    }

    let thresholds: ContextThresholds | null = null;
    try {
      thresholds = await resolveThresholds(agent.model, agent.compaction, api.models);
    } catch (err) {
      reportContextDiagnostic('beforeRequest.resolveThresholds', err);
    }

    let allowedSpillDirs: readonly string[] = [];
    let trustedBashSpillPaths: ReadonlyMap<string, readonly (string | undefined)[]> | undefined;
    try {
      allowedSpillDirs = await resolveAllowedSpillDirs(dataDir(), [publicId, String(api.conversationId)]);
      trustedBashSpillPaths = extractTrustedBashSpillPaths(view.entries, view.contributions);
    } catch (err) {
      reportContextDiagnostic('beforeRequest.resolveSpillProvenance', err);
    }

    const compactionHeadId = view.head?.kind === 'pi.compaction' ? Number(view.head.id) : 0;
    const existingPinnedWorkingState: PinnedWorkingState | undefined =
      view.head?.kind === 'pi.compaction' &&
      clearingDoc?.workingState?.compactionHeadId === compactionHeadId
        ? {
            compactionEntryId: compactionHeadId,
            text: clearingDoc.workingState.text,
          }
        : undefined;

    let workingState: WorkingStateInput | undefined;
    if (view.head?.kind === 'pi.compaction' && !existingPinnedWorkingState) {
      try {
        const readEntries: EntriesReader = (opts, limit, cursor) =>
          api.entries(opts, limit, cursor, callCtx);
        workingState = await buildWorkingState({
          nativeId: api.conversationId,
          publicId,
          isChild,
          view,
          readEntries,
        });
      } catch (err) {
        // Isolate working-state failures so clearing still executes.
        reportContextDiagnostic('beforeRequest.buildWorkingState', err);
      }
    }

    try {
      const shaped = shapeRequestMessages({
        messages: request.messages,
        thresholds,
        workingState,
        pinnedWorkingState: existingPinnedWorkingState,
        nowMs: now(),
        preCompactionAssistantCount: countPreCompactionAssistants(view),
        clearingState: clearingHintFromDoc(clearingDoc, compactionHeadId),
        hasCompactionHead: view.head?.kind === 'pi.compaction',
        allowedSpillDirs,
        trustedBashSpillPaths,
      });

      const shouldPersistClearing = (() => {
        if (shaped.clearedKeys.length === 0) return false;
        const sameBoundary = clearingDoc?.compactionHeadId === compactionHeadId;
        const existingProj =
          clearingDoc && sameBoundary
            ? clearingDoc.projections.find(p => p.assistantIndex === shaped.nextAssistantIndex)
            : undefined;
        return !(
          Boolean(clearingDoc) &&
          sameBoundary &&
          existingProj !== undefined &&
          sameStringArray(existingProj.clearedKeys, shaped.clearedKeys) &&
          shaped.clearedKeys.every(k => clearingDoc!.clearedKeys.includes(k))
        );
      })();

      const shouldPersistWorkingState =
        view.head?.kind === 'pi.compaction' &&
        !existingPinnedWorkingState &&
        workingState !== undefined;

      if ((shouldPersistClearing || shouldPersistWorkingState) && conv) {
        await conv
          .commit(async tx => {
            const doc = await tx.doc(ContextClearingDoc, api.conversationId);
            if (doc.compactionHeadId !== compactionHeadId) {
              doc.compactionHeadId = compactionHeadId;
              doc.clearedKeys = [];
              doc.projections = [];
              doc.workingState = null;
            }
            if (shouldPersistWorkingState && doc.workingState?.compactionHeadId !== compactionHeadId) {
              doc.workingState = {
                compactionHeadId,
                text: shaped.workingStateText,
              };
            }
            if (shouldPersistClearing) {
              const pinned = new Set(doc.clearedKeys);
              for (const key of shaped.clearedKeys) pinned.add(key);
              doc.clearedKeys = [...pinned];
              const nextProj = doc.projections.filter(
                p => p.assistantIndex !== shaped.nextAssistantIndex,
              );
              nextProj.push({
                assistantIndex: shaped.nextAssistantIndex,
                clearedKeys: [...shaped.clearedKeys],
              });
              // Zero-usage responses advance the window without replacing
              // the usage baseline. Keep its projection until usage advances.
              const oldest = nextProj.length - MAX_CLEARING_PROJECTIONS;
              doc.projections = nextProj.filter((p, i) =>
                i >= oldest || p.assistantIndex === shaped.usageAssistantIndex,
              );
            }
          }, callCtx)
          .catch(err => reportContextDiagnostic('beforeRequest.persistClearingProjection', err));
      }

      return shaped.changed ? { messages: shaped.messages } : undefined;
    } catch (err) {
      reportContextDiagnostic('beforeRequest.shapeRequestMessages', err);
      return undefined;
    }
  };

  async function inspectConversation(
    conversationId: string,
    preloaded?: ContextInspectionPreloaded,
  ): Promise<ContextEngineeringMetrics> {
    const conversations = ctx.use('conversations');
    const conversation = await conversations.resolve(conversationId);
    const [agent, view, rootId, clearingDoc] = await Promise.all([
      preloaded?.agent ? Promise.resolve(preloaded.agent) : conversation.agent(BACKGROUND_CONTEXT),
      conversation.context(BACKGROUND_CONTEXT),
      conversations.rootOf(conversation.id).catch(err => {
        reportContextDiagnostic('inspect.rootOf', err);
        return undefined;
      }),
      ctx.harness().snapshot(ContextClearingDoc, conversation.id, BACKGROUND_CONTEXT).catch(err => {
        reportContextDiagnostic('inspect.clearingDoc', err);
        return undefined;
      }),
    ]);
    const isChild = Boolean(rootId && conversationId !== rootId);
    const thresholds = await resolveThresholds(agent.model, agent.compaction);
    const allowedSpillDirs = await resolveAllowedSpillDirs(dataDir(), [
      conversationId,
      String(conversation.id),
    ]);
    const trustedBashSpillPaths = extractTrustedBashSpillPaths(view.entries, view.contributions);

    const compactionHeadId = view.head?.kind === 'pi.compaction' ? Number(view.head.id) : 0;
    const pinnedWorkingState: PinnedWorkingState | undefined =
      view.head?.kind === 'pi.compaction' &&
      clearingDoc?.workingState?.compactionHeadId === compactionHeadId
        ? {
            compactionEntryId: compactionHeadId,
            text: clearingDoc.workingState.text,
          }
        : undefined;

    let workingState: WorkingStateInput | undefined;
    if (view.head?.kind === 'pi.compaction' && !pinnedWorkingState) {
      const readEntries: EntriesReader = (opts, limit, cursor) =>
        conversation.entries(opts, limit, cursor, BACKGROUND_CONTEXT);
      workingState = await buildWorkingState({
        nativeId: conversation.id,
        publicId: conversationId,
        isChild,
        view,
        readEntries,
        preloadedEntries: preloaded?.entries,
      });
    }

    const shaped = shapeRequestMessages({
      messages: view.messages,
      thresholds,
      workingState,
      pinnedWorkingState,
      nowMs: now(),
      preCompactionAssistantCount: countPreCompactionAssistants(view),
      clearingState: clearingHintFromDoc(clearingDoc, compactionHeadId),
      hasCompactionHead: view.head?.kind === 'pi.compaction',
      allowedSpillDirs,
      trustedBashSpillPaths,
    });
    const spillFilesCount = await countSpillFiles(dataDir(), [conversationId, String(conversation.id)]);
    return {
      clearedToolResults: shaped.clearedToolResults,
      spillFilesCount,
      workingStateReminderCount: shaped.workingStateReminderCount,
      hasWorkingStateReminder: shaped.hasWorkingStateReminder,
      effectiveTokens: shaped.effectiveTokens,
      occupancyPercent: shaped.occupancyPercent,
      blockingThreshold: shaped.blockingThreshold,
    };
  }

  return {
    name: 'context',
    description: 'Identity, project instructions, environment, and Core-owned context engineering policy.',
    start() {
      scheduleSpillCleanup(dataDir(), now(), undefined, { force: true });
    },
    api: {
      inspectConversation,
      setPolicyOverride(override) {
        policyOverride = override;
      },
      getPolicyOverride: () => policyOverride,
    } satisfies ContextApi,
    hooks: [
      hook(GenerationTask, {
        beforeRequest,
      }),
    ],
    sections: [
      section(
        'core',
        input => {
          const hasAskOwner = input.agent.tools.some(tool => tool.name === 'ask_owner');
          return [
            promptConstants.core,
            ...(hasAskOwner ? [promptConstants.askOwner] : []),
            `Home: ${home}.`,
          ].join('\n');
        },
        { tag: false },
      ),
      section('soul', async input => {
        const { conversationId } = input;
        const customSoul = await promptFile(join(home, 'SOUL.md'), FILE_LIMIT);
        const fallbackBase = customSoul ?? promptConstants.base;
        if (!ctx.has('self')) return fallbackBase;
        const conversations = ctx.use('conversations');
        if ((await conversations.idOf(conversationId)) !== (await conversations.rootOf(conversationId))) {
          return fallbackBase;
        }
        const at = promptNow(input);
        const created = await conversations.createdAtOf(conversationId);
        const self = ctx.use('self');
        const ground = self.ground(at, created);
        const dispositions = self.heldDispositions(at, created);
        const dispositionsText = dispositions.length
          ? dispositions.map(item => `- (${item.kind}) ${item.statement}`).join('\n')
          : '';
        return [customSoul ?? ground.base, ground.narrative, ground.relationship, dispositionsText]
          .filter(Boolean)
          .join('\n\n');
      }),
      section('global', async () => {
        const globalPath = join(home, 'AGENTS.md');
        const text = await promptFile(globalPath, FILE_LIMIT);
        return text ? `Global instructions from ${globalPath}:\n\n${text}` : undefined;
      }),
      section('project', async ({ env }) => {
        if (!env) return undefined;
        const inHomeDir = await sameDirectory(env.cwd, home);
        for (const name of ['AGENTS.md', 'CLAUDE.md']) {
          if (inHomeDir && name === 'AGENTS.md') {
            if (await promptFile(join(home, 'AGENTS.md'), FILE_LIMIT)) return undefined;
            continue;
          }
          const text = await promptFile(join(env.cwd, name), FILE_LIMIT);
          if (text) return `Instructions from ${join(env.cwd, name)}:\n\n${text}`;
        }
        return undefined;
      }),
    ],
    tailSections: [
      section('environment', input =>
        [
          `Working directory: ${input.env?.cwd ?? homedir()}`,
          `Platform: ${platform()}`,
          `Date: ${localDay(promptNow(input)).date}`,
        ].join('\n'),
      ),
    ],
  };
});
