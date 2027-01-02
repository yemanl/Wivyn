import { delegationKey } from './ledger-schema.js';
import { resolve } from 'node:path';
import type { Message, UserMessage } from '@earendil-works/pi-ai';
import {
  GenerationTask,
  ToolTask,
  type Conversation,
  type ToolRegistration,
} from '@earendil-works/pi-durable';
import {
  ModuleError,
  serve,
  task,
  FOLLOWUP_TASK_TOOL,
  INTERRUPT_AGENT_TOOL,
  LIST_AGENTS_TOOL,
  SEND_MESSAGE_TOOL,
  SPAWN_AGENT_TOOL,
  WAIT_AGENT_TOOL,
} from '@wivyn/protocol';
import { APPLY_PATCH_TOOL_NAME, extractFileToolPaths } from '../../runtime/apply-patch-paths.js';
import { CODEMODE_TOOL_NAME } from '../../runtime/codemode-evidence.js';
import {
  BACKGROUND_CONTEXT,
  defineDoc,
  defineModule,
  hook,
  type ModuleFactory,
  type ModuleTool,
  section,
} from '../../runtime/module.js';
import { createSubagentManager, type SubagentState } from './background.js';
import {
  openTasksLedger,
  type SubagentFileChangeRecord,
  type SubagentRecord,
  type TaskBriefingOptions,
  type TasksLedger,
} from './ledger.js';
import { CHILD_SUBAGENT_GUIDE, childInstructions, ROOT_SUBAGENT_GUIDE } from './prompts.js';
import { migrateSubagentStorage } from './storage-recovery.js';
import { createV2SubagentTools, ROOT_ONLY_V2_ERROR } from './v2-tools.js';
import type { WorktreeRuntimeOptions } from './worktree.js';

export type TaskModuleOptions = {
  /** Test-only override for `wait_agent` minimum timeout clamp (production default: 10_000 ms). */
  minWaitTimeoutMs?: number | undefined;
  /** Test-only override for idle-parent wake-up coalescing window (production default: 40 ms). */
  coalesceMs?: number | undefined;
  /** Test-only override for worktree APFS CoW behavior. */
  worktreeOptions?: WorktreeRuntimeOptions | undefined;
};

export type ChildDelegationIdentity = {
  readonly agentId: string;
  readonly agentPath: string;
  readonly delegatedTask: string;
  readonly delegatedRequestId: string;
};

export type TaskContributor = { agentId: string; turnNumber: number };

export type TaskApi = {
  promotedIds(): ReadonlySet<string>;
  promote(taskId: string, conversationId: string): boolean;
  submitPromoted(taskId: string, requestId: string, message: string): Promise<void>;
  interruptPromoted(taskId: string): Promise<void>;
  interruptActive(ownerConversationId: string): Promise<void>;
  archiveOwner(ownerConversationId: string): Promise<void>;
  archivePromoted(taskId: string): Promise<void>;
  taskContributorsForReport(conversationId: string, requestId: string): TaskContributor[];
  taskRouteKeys(turn: TaskContributor): string[] | undefined;
  onDispatch(listener: (task: SubagentRecord) => void): () => void;
  /** List subagents owned by `ownerConversationId`, newest first. */
  listTasks(ownerConversationId: string, options?: { limit?: number }): SubagentRecord[];
  /** List active and unreported completed/errored subagents owned by `ownerConversationId`. */
  listActiveOrUnreportedTasks(
    ownerConversationId: string,
    options?: { limit?: number },
  ): { readonly tasks: SubagentRecord[]; readonly total: number };
  /** List all open (non-shutdown or cleanup-pending) subagents owned by `ownerConversationId`. */
  listOpenTasks(
    ownerConversationId: string,
    options?: { limit?: number },
  ): { readonly tasks: SubagentRecord[]; readonly total: number };
  /** Durable shared-workspace subagent file-change and shell-effect events attributed to `parentRequestId`. */
  listSharedFileChangesByRequest(
    ownerConversationId: string,
    parentRequestId: string,
  ): SubagentFileChangeRecord[];
  /** Persisted delegated task identity for a child conversation (Risk 3: survives full fork & compaction). */
  getChildDelegation(nativeId: Conversation['id']): Promise<ChildDelegationIdentity | undefined>;
  taskIdForReport(conversationId: string, requestId: string): string | undefined;
  /** All contributing subagent IDs for a report/wake request ID (M3: preserves coalesced provenance). */
  taskIdsForReport(conversationId: string, requestId: string): string[];
  /** Drains queued `/root` mailbox updates passively before an admitted owner turn (M1). */
  drainRootMailboxBeforeTurn(treeId: string, parentHandle: Conversation): Promise<number>;
  beginSharedShellObservation(nativeId: Conversation['id'], toolName: string): (() => Promise<void>) | undefined;
  /** Records shell-observed file mutations made by a shared-workspace subagent (including failed shell commands, H5). */
  recordSharedShellObservation(
    childNativeId: Conversation['id'],
    observedChanges: readonly string[],
    toolName?: string,
  ): Promise<void>;
  /** Returns owner conversation & origin request ID for an active shared-workspace child (H5). */
  sharedChildOrigin(
    childNativeId: Conversation['id'],
  ): Promise<{ readonly rootConversationId: string; readonly rootRequestId: string } | undefined>;
  /** Read-only cross-conversation subagent query with an exclusive (timestamp, ID) cursor in either time order. */
  listTasksForBriefing(options?: TaskBriefingOptions): SubagentRecord[];
  /** Whether a registered tool name is permitted under ordinary subagent restrictions. */
  isPermittedForSubagent(toolName: string): boolean;
  /** Regenerates ordinary shared-workspace built-in instructions for a subagent. */
  buildChildInstructions(params: { readonly taskName: string; readonly agentPath: string }): string;
  /** Get one subagent record if owned by `ownerConversationId`. */
  getTask(ownerConversationId: string, taskId: string): SubagentRecord | undefined;
  /** Shut down a subagent if owned by `ownerConversationId`. */
  stopTask(ownerConversationId: string, taskId: string): Promise<SubagentRecord | undefined>;
};

declare module '../../runtime/module.js' {
  interface ModuleApis {
    task: TaskApi;
  }
}

const SUBAGENT_BLOCKED = 'This tool is not permitted for this subagent.';

const CHILD_ALLOWED_SUBAGENT_TOOLS = new Set<string>([
  SEND_MESSAGE_TOOL,
  WAIT_AGENT_TOOL,
  LIST_AGENTS_TOOL,
]);

const CHILD_BLOCKED_SUBAGENT_TOOLS = new Set<string>([
  SPAWN_AGENT_TOOL,
  FOLLOWUP_TASK_TOOL,
  INTERRUPT_AGENT_TOOL,
]);

function isSubagentDoc(sub: SubagentState | undefined): sub is SubagentState {
  return Boolean(sub?.isSubagent);
}

export const SubagentDoc = defineDoc<SubagentState>({
  kind: 'wivyn.subagent',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  initial: () => ({
    isSubagent: false,
    agentId: null,
    agentPath: null,
    treeId: null,
    parentConversationId: null,
    parentNativeId: null,
    delegatedTask: null,
    delegatedRequestId: null,
    projectCwd: null,
    isolation: 'shared',
    sourceRepoDir: null,
    worktreePath: null,
  }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 50,
});

export function taskModule(options: TaskModuleOptions = {}): ModuleFactory {
  return defineModule(ctx => {
    const conversations = () => ctx.use('conversations');
    let ledger: TasksLedger | undefined;

    const isPermittedForSubagent = (tool: ModuleTool | undefined): boolean => {
      if (!tool || CHILD_BLOCKED_SUBAGENT_TOOLS.has(tool.name) || tool.waitsOnOwner) return false;
      if (CHILD_ALLOWED_SUBAGENT_TOOLS.has(tool.name)) return true;
      const owner = ctx.toolModule(tool.name);
      if (owner?.rootOnly || (owner?.name === 'memory' && tool.name !== 'memory_recall')) {
        return false;
      }
      if (tool.name === CODEMODE_TOOL_NAME) return true;
      return true;
    };

    const toolsFor = (offered: readonly ToolRegistration[]) =>
      offered.filter(item => isPermittedForSubagent(ctx.tool(item.name)));

    const manager = createSubagentManager({
      ctx,
      getLedger: () => ledger,
      subagentDoc: SubagentDoc,
      toolsFor,
      minWaitTimeoutMs: options.minWaitTimeoutMs,
      coalesceMs: options.coalesceMs,
      worktreeOptions: options.worktreeOptions,
    });

    const tools = createV2SubagentTools({
      ctx,
      getLedger: () => ledger,
      subagentDoc: SubagentDoc,
      manager,
    });

    // Promotion is monotonic. Read the set once at startup and update it only after SQLite commits.
    let promoted = new Set<string>();

    async function recordSharedWorkspaceEdits(
      sub: SubagentState,
      toolName: string,
      args: unknown,
      result: { isError?: boolean; details?: unknown },
      cwd: string | undefined,
    ): Promise<void> {
      if (!ledger) return;
      const agentId = sub.agentId;
      const ownerId = sub.parentConversationId;
      if (!agentId || !ownerId) return;

      const filePaths: string[] = [];
      if ((toolName === APPLY_PATCH_TOOL_NAME || toolName === 'write' || toolName === 'edit') && !result.isError) {
        const base = cwd ?? sub.projectCwd ?? undefined;
        for (const rawPath of extractFileToolPaths(toolName, args)) {
          filePaths.push(base ? resolve(base, rawPath) : rawPath);
        }
      } else if (toolName === 'bash') {
        const details = result.details as { observedChanges?: unknown } | undefined;
        if (Array.isArray(details?.observedChanges)) {
          for (const item of details.observedChanges) {
            if (typeof item === 'string' && item.trim()) filePaths.push(item.trim());
          }
        }
      }
      if (filePaths.length === 0) return;

      await recordSharedFilePaths(sub, filePaths, toolName);
    }

    async function recordSharedFilePaths(
      sub: SubagentState,
      filePaths: readonly string[],
      toolName: string,
    ): Promise<void> {
      if (!ledger || filePaths.length === 0) return;
      const agentId = sub.agentId;
      const ownerId = sub.parentConversationId;
      if (!agentId || !ownerId) return;

      const row = ledger.get(agentId);
      const parentEntryId = await manager.latestParentEntryId(ownerId);
      const treeId = sub.treeId ?? ownerId;
      const agentPath = sub.agentPath ?? row?.agentPath ?? `/root/${agentId}`;
      const turnNumber = row?.turnCount ?? 1;
      const originRequestId = ledger.turnOrigins(agentId, turnNumber).at(-1) ?? row?.parentRequestId ?? null;

      for (const filePath of new Set(filePaths)) {
        const trimmed = filePath.trim();
        if (!trimmed) continue;
        ledger.recordSubagentFileChange({
          treeId,
          ownerConversationId: ownerId,
          agentId,
          agentPath,
          turnNumber,
          originRequestId,
          filePath: trimmed,
          toolName,
          parentEntryId,
        });
      }
    }

    return {
      name: 'task',
      description:
        'Codex Multi-Agent V2 subagent system (spawn_agent, send_message, followup_task, wait_agent, interrupt_agent, list_agents) with per-agent project directories and a durable tree mailbox.',
      api: {
        promotedIds: () => promoted,
        promote(taskId, child) {
          if (!ledger?.promote(taskId, child)) return false;
          promoted.add(child);
          return true;
        },
        async submitPromoted(taskId, requestId, message) {
          const row = ledger?.get(taskId);
          if (!row?.promoted || row.retired || row.status === 'shutdown') throw new ModuleError('unknown_conversation');
          const previous = ledger?.getSubmission(taskId, requestId);
          if (previous && previous.message !== message) throw new ModuleError('request_id_conflict');
          const result = await manager.followupTask({
            treeId: row.treeId, ownerConversationId: row.ownerConversationId,
            callerAgentId: row.ownerConversationId, callerPath: '/root', target: row.agentPath,
            parentRequestId: null, submissionId: requestId, message, ownerInput: true,
            capture(id, submission) {
              if (ctx.has('proactivity')) ctx.use('proactivity').captureTasks([delegationKey(id, submission)], { owner: true });
            },
          });
          if (!result.ok) throw new ModuleError('conversation_busy');
        },
        async interruptPromoted(taskId) {
          const row = ledger?.get(taskId);
          if (!row?.promoted) throw new ModuleError('unknown_conversation');
          if (row.status !== 'running' && row.status !== 'pending_init' && !row.interruptPending) return;
          const result = await manager.interruptAgent({
            treeId: row.treeId, ownerConversationId: row.ownerConversationId, callerPath: '/root', target: row.agentPath,
          });
          if (!result.ok) throw new ModuleError('conversation_busy');
        },
        onDispatch: manager.onDispatch,
        async interruptActive(ownerConversationId) {
          // listByTree orders active agents first. Idle agents remain reusable.
          const active = ledger?.listByTree(ownerConversationId).filter(row =>
            row.status === 'pending_init' || row.status === 'running' || row.interruptPending,
          ) ?? [];
          const results = await Promise.all(active.map(row => manager.interruptAgent({
            treeId: row.treeId, ownerConversationId, callerPath: '/root', target: row.agentPath,
          })));
          for (const result of results) if (!result.ok) throw new Error(result.error);
        },
        async archiveOwner(ownerConversationId) {
          const active = ledger?.listByTree(ownerConversationId).filter(row =>
            row.status === 'pending_init' || row.status === 'running' || row.interruptPending,
          ) ?? [];
          const results = await Promise.all(active.map(row => manager.interruptAgent({
            treeId: row.treeId, ownerConversationId, callerPath: '/root', target: row.agentPath,
          })));
          for (const result of results) if (!result.ok) throw new Error(result.error);
          await manager.cleanupWorktreesForOwner(ownerConversationId);
        },
        async archivePromoted(taskId) {
          const row = ledger?.get(taskId);
          if (!row?.promoted) throw new ModuleError('unknown_conversation');
          if (row.status === 'running' || row.status === 'pending_init' || row.interruptPending) {
            const result = await manager.interruptAgent({
              treeId: row.treeId, ownerConversationId: row.ownerConversationId, callerPath: '/root', target: row.agentPath,
            });
            if (!result.ok) throw new ModuleError('conversation_busy');
          }
          await manager.cleanupWorktreeForTask(taskId);
        },
        listTasks: (ownerConversationId, opts) => manager.listTasks(ownerConversationId, opts),
        listActiveOrUnreportedTasks: (ownerConversationId, opts) =>
          ledger
            ? ledger.listActiveOrUnreportedByOwner(ownerConversationId, opts)
            : { tasks: [], total: 0 },
        listOpenTasks: (ownerConversationId, opts) =>
          ledger ? ledger.listOpenByOwner(ownerConversationId, opts) : { tasks: [], total: 0 },
        listSharedFileChangesByRequest: (ownerConversationId, parentRequestId) =>
          ledger ? ledger.listSharedFileChangesByRequest(ownerConversationId, parentRequestId) : [],
        async getChildDelegation(nativeId) {
          const snap = await ctx
            .harness()
            .snapshot(SubagentDoc, nativeId, BACKGROUND_CONTEXT)
            .catch(() => undefined);
          if (snap?.isSubagent && snap.delegatedTask && snap.delegatedRequestId && snap.agentId) {
            return {
              agentId: snap.agentId,
              agentPath: snap.agentPath ?? `/root/${snap.agentId}`,
              delegatedTask: snap.delegatedTask,
              delegatedRequestId: snap.delegatedRequestId,
            };
          }
          const row = ledger?.getByChildNativeId(nativeId as number);
          if (row) {
            return {
              agentId: row.id,
              agentPath: row.agentPath,
              delegatedTask: row.delegatedTask,
              delegatedRequestId: row.delegatedRequestId,
            };
          }
          return undefined;
        },
        taskIdForReport(conversationId, requestId) {
          const ids = ledger ? ledger.getTaskIdsByReportRequestId(requestId) : [];
          for (const id of ids) {
            const task = ledger?.get(id);
            if (task?.ownerConversationId === conversationId) return task.id;
          }
          return undefined;
        },
        taskContributorsForReport(conversationId, requestId) {
          const turns = ledger?.taskContributorsForReport(requestId) ?? [];
          return turns.every(c => ledger?.get(c.agentId)?.ownerConversationId === conversationId)
            ? turns : [];
        },
        taskRouteKeys({ agentId, turnNumber }) {
          return ledger?.taskRouteKeys(agentId, turnNumber);
        },
        taskIdsForReport(conversationId, requestId) {
          if (!ledger) return [];
          const ids = ledger.getTaskIdsByReportRequestId(requestId);
          return ids.filter(id => ledger?.get(id)?.ownerConversationId === conversationId);
        },
        async drainRootMailboxBeforeTurn(treeId, parentHandle) {
          if (!ledger) return 0;
          return manager.drainMailboxToActiveConversation(treeId, treeId, parentHandle, {
            kinds: ['MESSAGE'],
          });
        },
        beginSharedShellObservation(nativeId, toolName) {
          const row = ledger?.getByChildNativeId(nativeId as number);
          if (!ledger || !row) return;
          // Empty path means possible effects, never a claim that a file was edited.
          const event = ledger.recordSubagentFileChange({
            treeId: row.treeId,
            ownerConversationId: row.ownerConversationId,
            agentId: row.id,
            agentPath: row.agentPath,
            turnNumber: row.turnCount,
            originRequestId: row.parentRequestId,
            filePath: '',
            toolName,
            parentEntryId: null,
          });
          return async () => {
            const end = await manager.latestParentEntryId(row.ownerConversationId);
            if (end !== null) ledger?.finishShellObservation(event.id, end);
          };
        },
        async recordSharedShellObservation(childNativeId, observedChanges, toolName = 'bash') {
          if (!ledger || observedChanges.length === 0) return;
          const snap = await ctx
            .harness()
            .snapshot(SubagentDoc, childNativeId, BACKGROUND_CONTEXT)
            .catch(() => undefined);
          if (!isSubagentDoc(snap)) return;
          await recordSharedFilePaths(snap, observedChanges, toolName);
        },
        async sharedChildOrigin(childNativeId) {
          if (!ledger) return undefined;
          const snap = await ctx
            .harness()
            .snapshot(SubagentDoc, childNativeId, BACKGROUND_CONTEXT)
            .catch(() => undefined);
          if (!isSubagentDoc(snap) || !snap.agentId || !snap.parentConversationId) {
            return undefined;
          }
          const row = ledger.get(snap.agentId);
          if (!row?.parentRequestId) return undefined;
          return {
            rootConversationId: snap.parentConversationId,
            rootRequestId: row.parentRequestId,
          };
        },
        listTasksForBriefing: opts => manager.listTasksForBriefing(opts),
        isPermittedForSubagent: toolName => isPermittedForSubagent(ctx.tool(toolName)),
        buildChildInstructions: params => childInstructions(params),
        getTask: (ownerConversationId, taskId) => manager.getTask(ownerConversationId, taskId),
        stopTask: (ownerConversationId, taskId) => manager.stopTask(ownerConversationId, taskId),
      } satisfies TaskApi,
      methods: serve(task, {
        async projects({ ownerConversationId }) {
          return ledger?.projects(ownerConversationId) ?? [];
        },
        async promote({ conversationId }) {
          const metadata = await ctx.use('conversations').promote(conversationId);
          return { ...metadata, promoted: true as const };
        },
      }),
      async start() {
        ledger = await openTasksLedger(ctx.directory, ctx.now);
        promoted = ledger.promotedIds();
        manager.start();
      },
      ready() {
        if (ctx.has('proactivity')) {
          ledger?.recoverMessageRoutes((key, owner, sender, request, senderTurn) => {
            const runId = sender === owner && request && ctx.has('automations')
              ? ctx.use('automations').runIdForRequest(owner, request)
              : undefined;
            // An empty origin captures a muted route when historical provenance is missing.
            ctx.use('proactivity').captureTasks([key], senderTurn
              ? { taskTurn: { ownerConversationId: owner, agentId: sender, turnNumber: senderTurn } }
              : { runId });
          });
        }
        manager.ready();
      },
      async stop() {
        await manager.stop();
        ledger?.close();
        ledger = undefined;
      },
      contributes: {
        'conversations.preResume': async () => {
          if (!ledger) throw new Error('Subagent storage unavailable');
          await migrateSubagentStorage(ctx, ledger, SubagentDoc);
          await manager.prepareRecovery();
        },
      },
      tools,
      sections: [
        section('task', async (input, renderCtx) => {
          const sub = await input.read.snapshot(SubagentDoc, input.conversationId, renderCtx);
          if (isSubagentDoc(sub)) {
            return input.agent.tools.some(t => t.name === SEND_MESSAGE_TOOL)
              ? CHILD_SUBAGENT_GUIDE
              : undefined;
          }
          return input.agent.tools.some(t => t.name === SPAWN_AGENT_TOOL)
            ? ROOT_SUBAGENT_GUIDE
            : undefined;
        }),
      ],
      hooks: [
        hook(GenerationTask, {
          beforeRequest: async (request, api, hookCtx) => {
            try {
              const handle = await ctx.harness().conversation(api.conversationId, hookCtx);
              if (!handle) return undefined;
              const view = await handle.context(hookCtx);
              if (!view.entries.some(e => e.kind === 'wivyn.task-report')) return undefined;
              const taskReportIndices = new Set<number>();
              let msgIdx = 0;
              for (let i = 0; i < view.entries.length; i++) {
                const contrib = view.contributions[i] ?? view.entries[i]!.model ?? [];
                if (view.entries[i]!.kind === 'wivyn.task-report') {
                  for (let k = 0; k < contrib.length; k++) taskReportIndices.add(msgIdx + k);
                }
                msgIdx += contrib.length;
              }
              const toBlocks = (content: UserMessage['content']) =>
                typeof content === 'string'
                  ? [{ type: 'text' as const, text: content }]
                  : [...content];
              const merged: Message[] = [];
              let changed = false;
              let prevWasTaskReport = false;
              for (let i = 0; i < request.messages.length; i++) {
                const msg = request.messages[i]!;
                const isReport = taskReportIndices.has(i);
                const prev = merged.at(-1);
                if (
                  prev &&
                  prev.role === 'user' &&
                  msg.role === 'user' &&
                  (prevWasTaskReport || isReport)
                ) {
                  merged[merged.length - 1] = {
                    ...msg,
                    content: [...toBlocks(prev.content), ...toBlocks(msg.content)],
                  };
                  prevWasTaskReport = prevWasTaskReport || isReport;
                  changed = true;
                  continue;
                }
                merged.push(msg);
                prevWasTaskReport = isReport;
              }
              return changed ? { messages: merged } : undefined;
            } catch {
              return undefined;
            }
          },
          afterTools: async (_assistant, _results, api, hookCtx) => {
            try {
              if (!ledger) return undefined;
              const sub = await api.snapshot(SubagentDoc, api.conversationId, hookCtx);
              const handle = await ctx.harness().conversation(api.conversationId, hookCtx);
              if (!handle) return undefined;
              if (isSubagentDoc(sub) && sub.agentId) {
                const treeId = sub.treeId ?? sub.parentConversationId;
                if (treeId && ledger.listUndeliveredMailbox(treeId, sub.agentId, { kinds: ['MESSAGE'] }).length > 0) {
                  await manager.drainMailboxToActiveConversation(treeId, sub.agentId, handle, {
                    kinds: ['MESSAGE'],
                  });
                }
              } else {
                const [publicId, rootId] = await Promise.all([
                  conversations().idOf(api.conversationId),
                  conversations().rootOf(api.conversationId),
                ]);
                if (
                  publicId &&
                  rootId &&
                  publicId === rootId &&
                  ledger.listUndeliveredMailbox(publicId, publicId, { kinds: ['MESSAGE'] }).length > 0
                ) {
                  await manager.drainMailboxToActiveConversation(publicId, publicId, handle, {
                    kinds: ['MESSAGE'],
                  });
                }
              }
            } catch {
              // Never interfere with tool round completion.
            }
            return undefined;
          },
          onRunEnd: async (_end, api) => {
            try {
              const [publicId, rootId] = await Promise.all([
                conversations().idOf(api.conversationId),
                conversations().rootOf(api.conversationId),
              ]);
              if (publicId && rootId && publicId === rootId) {
                manager.onParentRunEnd(publicId);
              }
            } catch {
              // Never interfere with run end observation.
            }
          },
        }),
        hook(ToolTask, {
          beforeTool: async (call, api, callCtx) => {
            const sub = await api.snapshot(SubagentDoc, api.conversationId, callCtx);
            if (!isSubagentDoc(sub)) return undefined;
            if (CHILD_BLOCKED_SUBAGENT_TOOLS.has(call.name)) {
              return { block: ROOT_ONLY_V2_ERROR };
            }
            const targetTool = ctx.tool(call.name);
            if (!isPermittedForSubagent(targetTool)) {
              return { block: SUBAGENT_BLOCKED };
            }
            return undefined;
          },
        }),
      ],
      wraps: [
        {
          all: true,
          wrap: (tool: ModuleTool): ModuleTool => ({
            ...tool,
            async execute(args, call, callCtx) {
              const sub = await call.snapshot(SubagentDoc, call.conversationId, callCtx);
              if (!isSubagentDoc(sub)) return tool.execute(args, call, callCtx);
              if (CHILD_BLOCKED_SUBAGENT_TOOLS.has(tool.name)) {
                return { isError: true, output: [{ type: 'text', text: ROOT_ONLY_V2_ERROR }] };
              }
              const targetTool = ctx.tool(tool.name);
              if (!isPermittedForSubagent(targetTool)) {
                return { isError: true, output: [{ type: 'text', text: SUBAGENT_BLOCKED }] };
              }
              const result = await tool.execute(args, call, callCtx);
              if (!('kind' in result)) {
                await recordSharedWorkspaceEdits(sub, tool.name, args, result, call.env?.cwd);
                if (result.control?.addTools?.length) {
                  const safeAdded = result.control.addTools.filter((name: string) =>
                    isPermittedForSubagent(ctx.tool(name)),
                  );
                  return { ...result, control: { ...result.control, addTools: safeAdded } };
                }
              }
              return result;
            },
          }),
        },
      ],
    };
  });
}

export default taskModule();
