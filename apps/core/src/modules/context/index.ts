import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import {
  GenerationTask,
  type ConversationId,
  type EntryRecord,
  type GenerationHooks,
} from '@earendil-works/pi-durable';
import type { ContextEngineeringMetrics } from '@wivyn/protocol';
import { extractRecentFilePaths } from '../../runtime/context-files.js';
import { localDay } from '../../runtime/local-day.js';
import {
  BACKGROUND_CONTEXT,
  defineModule,
  hook,
  promptFile,
  section,
  type ModuleContext,
} from '../../runtime/module.js';
import { countSpillFiles, dataDirectoryFromModuleDir } from '../../runtime/tool-output.js';
import {
  computeContextThresholds,
  resolveEffectiveCompactionPolicy,
  shapeRequestMessages,
  type ContextPolicyOverride,
  type ContextThresholds,
} from './policy.js';
import { promptConstants } from './prompts.js';
import type { WorkingStateInput, WorkingStateProcess, WorkingStateTask } from './working-state.js';

export type ContextApi = {
  /** Inspect M9 context engineering diagnostics for `conversationId` (projected clearing, spills, working state, budget band). */
  inspectConversation(conversationId: string): Promise<ContextEngineeringMetrics>;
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

async function readAllConversationEntries(
  readEntries: (
    cursor: Parameters<NonNullable<Parameters<GenerationHooks['beforeRequest']>[1]['entries']>>[2],
  ) => Promise<{
    readonly items: readonly EntryRecord[];
    readonly next?: Parameters<NonNullable<Parameters<GenerationHooks['beforeRequest']>[1]['entries']>>[2];
  }>,
): Promise<EntryRecord[]> {
  const entries: EntryRecord[] = [];
  let cursor: Parameters<NonNullable<Parameters<GenerationHooks['beforeRequest']>[1]['entries']>>[2];
  do {
    const page = await readEntries(cursor);
    entries.push(...page.items);
    cursor = page.next;
  } while (cursor);
  return entries;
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

function findPlanTextInEntries(entries: readonly EntryRecord[], callId: string): string | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    for (const msg of entries[i]!.model ?? []) {
      if (msg.role !== 'assistant') continue;
      for (const block of msg.content) {
        if (block.type === 'toolCall' && block.id === callId && block.name === 'plan_ready') {
          const planText = block.arguments?.plan;
          if (typeof planText === 'string' && planText.trim().length > 0) {
            return planText.trim();
          }
        }
      }
    }
  }
  return null;
}

/**
 * Context: who Wivyn is, where it runs, and M9 Core-owned context engineering policy
 * (post-compaction working-state re-surfacing, threshold-gated restorable tool-result clearing,
 * and context-budget tail signals). Sections render before each request but only changed text is sent
 * again, keeping provider prompt caches warm.
 */
export default defineModule(ctx => {
  const { home, now } = ctx;
  const dataDir = () => ctx.dataDirectory ?? dataDirectoryFromModuleDir(ctx.directory);
  let policyOverride: ContextPolicyOverride | null = null;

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

  async function buildWorkingState(
    nativeId: ConversationId,
    view: Awaited<ReturnType<NonNullable<Awaited<ReturnType<ReturnType<ModuleContext['harness']>['conversation']>>>['context']>>,
    allEntries: readonly EntryRecord[],
  ): Promise<WorkingStateInput | undefined> {
    if (view.head?.kind !== 'pi.compaction') return undefined;
    const compactionEntryId = Number(view.head.id);

    const conversations = ctx.has('conversations') ? ctx.use('conversations') : undefined;
    const [publicId, rootId] = conversations
      ? await Promise.all([
          conversations.idOf(nativeId).catch(() => undefined),
          conversations.rootOf(nativeId).catch(() => undefined),
        ])
      : [undefined, undefined];
    const isChild = Boolean(publicId && rootId && publicId !== rootId);

    const todos = ctx.has('todo')
      ? await ctx.use('todo').read(nativeId).catch(() => [])
      : [];

    let activePlan: string | null = null;
    if (ctx.has('plan')) {
      const planState = await ctx.use('plan').activePlan(nativeId).catch(() => null);
      if (planState?.text?.trim()) {
        activePlan = planState.text.trim();
      } else if (planState?.ready) {
        activePlan = findPlanTextInEntries(allEntries, planState.ready);
      }
    }

    const tasks: WorkingStateTask[] = [];
    if (ctx.has('task') && publicId && !isChild) {
      const listed = ctx.use('task').listTasks(publicId);
      for (const row of listed) {
        const activeOrUnreported =
          row.status === 'queued' ||
          row.status === 'running' ||
          ((row.status === 'finished' || row.status === 'failed') && row.reportedAt === null);
        if (activeOrUnreported) {
          tasks.push({
            id: row.id,
            status: row.status,
            kind: row.kind,
            description: row.description,
          });
        }
      }
    }

    const processes: WorkingStateProcess[] =
      ctx.has('processes') && publicId
        ? [...ctx.use('processes').listRunning(publicId, { isChild })]
        : [];

    const recentFiles = extractRecentFilePaths(allEntries, 5);

    const keptEntryIds = new Set<number>(
      view.entries.filter(entry => entry.id !== view.head?.id).map(entry => Number(entry.id)),
    );
    const keptUserTexts = view.entries
      .filter(entry => entry.id !== view.head?.id)
      .map(messageTextOf)
      .filter(Boolean);

    let originalDelegation: string | null = null;
    if (isChild) {
      const firstUser = allEntries.find(entry => entry.kind === 'pi.user' && messageTextOf(entry).length > 0);
      if (firstUser && !keptEntryIds.has(Number(firstUser.id))) {
        const text = messageTextOf(firstUser);
        if (text && !keptUserTexts.some(kept => kept.includes(text))) {
          originalDelegation = text;
        }
      }
    } else if (conversations && publicId) {
      const turns = await conversations.turns(publicId).catch(() => []);
      const pendingTurn = [...turns]
        .reverse()
        .find(
          turn =>
            turn.status === 'pending' &&
            turn.message.trim().length > 0 &&
            turn.source?.kind !== 'backgroundTask' &&
            turn.provenance?.kind !== 'backgroundTask' &&
            turn.provenance?.kind !== 'routine' &&
            turn.provenance?.kind !== 'pulse',
        );
      if (pendingTurn) {
        const entryId = await conversations
          .requestEntry(publicId, pendingTurn.requestId)
          .catch(() => undefined);
        const text = pendingTurn.message.trim();
        const stillVerbatimInWindow =
          (entryId !== undefined && keptEntryIds.has(entryId)) ||
          keptUserTexts.some(kept => kept.includes(text));
        if (!stillVerbatimInWindow) {
          originalDelegation = text;
        }
      }
    }

    return {
      compactionEntryId,
      todos,
      activePlan,
      tasks,
      processes,
      recentFiles,
      originalDelegation,
    };
  }

  const beforeRequest: GenerationHooks['beforeRequest'] = async (request, api, callCtx) => {
    try {
      const conv = await ctx.harness().conversation(api.conversationId, callCtx);
      if (!conv) return undefined;
      const [agent, view] = await Promise.all([api.agent(callCtx), conv.context(callCtx)]);
      const thresholds = await resolveThresholds(agent.model, agent.compaction, api.models);

      let workingState: WorkingStateInput | undefined;
      if (view.head?.kind === 'pi.compaction') {
        const allEntries = await readAllConversationEntries(cursor =>
          api.entries({ order: 'ascending' }, 500, cursor, callCtx),
        );
        workingState = await buildWorkingState(api.conversationId, view, allEntries);
      }

      const shaped = shapeRequestMessages({
        messages: request.messages,
        thresholds,
        workingState,
        nowMs: now(),
      });
      return shaped.changed ? { messages: shaped.messages } : undefined;
    } catch {
      return undefined;
    }
  };

  async function inspectConversation(conversationId: string): Promise<ContextEngineeringMetrics> {
    const conversation = await ctx.use('conversations').resolve(conversationId);
    const [agent, view, allEntries] = await Promise.all([
      conversation.agent(BACKGROUND_CONTEXT),
      conversation.context(BACKGROUND_CONTEXT),
      readAllConversationEntries(cursor =>
        conversation.entries({ order: 'ascending' }, 500, cursor, BACKGROUND_CONTEXT),
      ),
    ]);
    const thresholds = await resolveThresholds(agent.model, agent.compaction);
    const workingState =
      view.head?.kind === 'pi.compaction'
        ? await buildWorkingState(conversation.id, view, allEntries)
        : undefined;
    const shaped = shapeRequestMessages({
      messages: view.messages,
      thresholds,
      workingState,
      nowMs: now(),
    });
    const spillFilesCount = await countSpillFiles(dataDir(), [conversationId, String(conversation.id)]);
    return {
      clearedToolResults: shaped.clearedToolResults,
      spillFilesCount,
      workingStateReminderCount: shaped.workingStateReminderCount,
      hasWorkingStateReminder: shaped.hasWorkingStateReminder,
      budgetBand: shaped.budgetBand,
    };
  }

  return {
    name: 'context',
    description: 'Identity, project instructions, environment, and Core-owned context engineering policy.',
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
      section('wivyn', () => `${promptConstants.principles}\n\nYour home is ${home}.`, { tag: false }),
      section('reply', () => promptConstants.reply, { tag: false }),
      section('soul', async input => {
        const { conversationId } = input;
        if (!ctx.has('self')) return promptConstants.base;
        const conversations = ctx.use('conversations');
        if ((await conversations.idOf(conversationId)) !== (await conversations.rootOf(conversationId))) {
          return promptConstants.base;
        }
        const at = promptNow(input);
        const created = await conversations.createdAtOf(conversationId);
        const self = ctx.use('self');
        const ground = self.ground(at, created);
        const dispositions = self.heldDispositions(at, created);
        const dispositionsText = dispositions.length
          ? dispositions.map(item => `- (${item.kind}) ${item.statement}`).join('\n')
          : '';
        return [ground.base, ground.narrative, ground.relationship, dispositionsText]
          .filter(Boolean)
          .join('\n\n');
      }),
      section('project', async ({ env }) => {
        if (!env) return undefined;
        for (const name of ['AGENTS.md', 'CLAUDE.md']) {
          const text = await promptFile(join(env.cwd, name), FILE_LIMIT);
          if (text) return `Instructions from ${join(env.cwd, name)}:\n\n${text}`;
        }
        return undefined;
      }),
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
