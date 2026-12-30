import { resolve } from 'node:path';
import type { Message, UserMessage } from '@earendil-works/pi-ai';
import {
  GenerationTask,
  ToolTask,
  type Conversation,
  type ToolRegistration,
} from '@earendil-works/pi-durable';
import {
  AGENT_BRANCH_TOOL,
  FOLLOWUP_TASK_TOOL,
  INTERRUPT_AGENT_TOOL,
  LIST_AGENTS_TOOL,
  SEND_MESSAGE_TOOL,
  SPAWN_AGENT_TOOL,
  WAIT_AGENT_TOOL,
} from '@wivyn/protocol';
import { CODEMODE_TOOL_NAME } from '../../runtime/codemode-evidence.js';
import {
  BACKGROUND_CONTEXT,
  defineDoc,
  defineModule,
  effectOf,
  hook,
  isExploreSafe,
  type ModuleFactory,
  type ModuleTool,
  section,
} from '../../runtime/module.js';
import { createSubagentManager, type SubagentState } from './background.js';
import { applyEditsDirectly, isolateDryRunToolArgs } from './helpers.js';
import {
  openTasksLedger,
  type StagedBranchSummary,
  type SubagentMergeEventRecord,
  type SubagentRecord,
  type TaskBriefingOptions,
  type TasksLedger,
} from './ledger.js';
import { CHILD_SUBAGENT_GUIDE, ROOT_SUBAGENT_GUIDE } from './prompts.js';
import {
  migrateSubagentStorage,
  recoverApplications,
  recoverFinalizations,
} from './storage-recovery.js';
import { createV2SubagentTools, ROOT_ONLY_V2_ERROR } from './v2-tools.js';
import { TurnWorkspaceManager, type WorkspaceFileEdit } from './workspace.js';

export type TaskModuleOptions = {
  /** Test-only override for `wait_agent` minimum timeout clamp (production default: 10_000 ms). */
  minWaitTimeoutMs?: number | undefined;
  /** Test-only override for idle-parent wake-up coalescing window (production default: 40 ms). */
  coalesceMs?: number | undefined;
};

export type ChildDelegationIdentity = {
  readonly agentId: string;
  readonly agentPath: string;
  readonly delegatedTask: string;
  readonly delegatedRequestId: string;
};

export type TaskApi = {
  onDispatch(listener: (task: SubagentRecord) => void): () => void;
  /** Whether `cwd` points inside an active LayerFS subagent workspace managed by this core instance. */
  isIsolatedWorkspace(cwd: string | null | undefined): boolean;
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
  /** Durable subagent file-change & branch-apply events attributed to `parentRequestId`. */
  listMergeEventsByRequest(
    ownerConversationId: string,
    parentRequestId: string,
  ): SubagentMergeEventRecord[];
  /** Persisted LayerFS `dry_run` staged branches produced under `parentRequestId` (used by `code_dry_run` routines). */
  listStagedBranchesForRequest(
    ownerConversationId: string,
    parentRequestId: string,
  ): StagedBranchSummary[];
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
const WORKSPACE_UNAVAILABLE =
  'Isolated LayerFS dry_run workspace is unavailable; refusing project-bound file execution to prevent direct host access.';

const CHILD_ALLOWED_SUBAGENT_TOOLS = new Set<string>([
  SEND_MESSAGE_TOOL,
  WAIT_AGENT_TOOL,
  LIST_AGENTS_TOOL,
]);

const CHILD_BLOCKED_SUBAGENT_TOOLS = new Set<string>([
  SPAWN_AGENT_TOOL,
  FOLLOWUP_TASK_TOOL,
  INTERRUPT_AGENT_TOOL,
  AGENT_BRANCH_TOOL,
]);

const WORKSPACE_BOUND_FILE_TOOLS = new Set([
  'read',
  'write',
  'edit',
  'bash',
  'grep',
  'find',
  'lsp',
  'process_start',
]);

function isWorkspaceBoundFileTool(tool: ModuleTool | undefined): boolean {
  if (!tool) return false;
  return effectOf(tool) === 'files' || WORKSPACE_BOUND_FILE_TOOLS.has(tool.name);
}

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
    parentPlanning: false,
    workspaceMode: 'shared',
    delegatedTask: null,
    delegatedRequestId: null,
  }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 50,
});

export function taskModule(options: TaskModuleOptions = {}): ModuleFactory {
  return defineModule(ctx => {
    const conversations = () => ctx.use('conversations');
    const localLockQueues = new Map<string, Promise<void>>();
    const withProjectPathLocks = async <T>(
      projectCwd: string,
      relPaths: readonly string[],
      operation: () => Promise<T>,
    ): Promise<T> => {
      if (ctx.has('changes')) {
        return ctx.use('changes').withProjectPathLocks(projectCwd, relPaths, operation);
      }
      const ordered = [...new Set(relPaths.map(rel => `${projectCwd}\0${rel}`))].sort();
      if (ordered.length === 0) return operation();
      const releases: Array<() => void> = [];
      for (const key of ordered) {
        const prev = localLockQueues.get(key) ?? Promise.resolve();
        let release!: () => void;
        const gate = new Promise<void>(resolveLock => {
          release = resolveLock;
        });
        const current = prev.then(() => gate);
        localLockQueues.set(key, current);
        await prev;
        releases.push(() => {
          release();
          if (localLockQueues.get(key) === current) localLockQueues.delete(key);
        });
      }
      try {
        return await operation();
      } finally {
        for (const release of releases.reverse()) release();
      }
    };

    const workspaces = new TurnWorkspaceManager(() => ctx.directory, ctx.now, withProjectPathLocks);
    const childMounts = new Map<Conversation['id'], { projectCwd: string; mountPath: string }>();
    let ledger: TasksLedger | undefined;

    const applyHostEdits = async (
      parent: string,
      rootRequestId: string | null,
      projectCwd: string,
      edits: readonly WorkspaceFileEdit[],
      applyOptions?: { alreadyLocked?: boolean },
    ): Promise<void> => {
      if (ctx.has('changes') && rootRequestId) {
        await ctx.use('changes').applySubagentChanges({
          rootConversationId: parent,
          rootRequestId,
          projectCwd,
          edits,
          alreadyLocked: applyOptions?.alreadyLocked,
        });
      } else {
        await applyEditsDirectly(projectCwd, edits);
      }
    };

    const isEffectivelyPlanning = async (sub: SubagentState): Promise<boolean> => {
      if (sub.parentPlanning) return true;
      if (ctx.has('plan') && sub.parentNativeId !== null && sub.parentNativeId !== undefined) {
        return ctx.use('plan').isPlanning(sub.parentNativeId as Conversation['id']);
      }
      return false;
    };

    const isPermittedForSubagent = (
      effectivePlanning: boolean,
      tool: ModuleTool | undefined,
    ): boolean => {
      if (!tool || CHILD_BLOCKED_SUBAGENT_TOOLS.has(tool.name) || tool.waitsOnOwner) return false;
      if (CHILD_ALLOWED_SUBAGENT_TOOLS.has(tool.name)) return true;
      const owner = ctx.toolModule(tool.name);
      if (owner?.rootOnly || (owner?.name === 'memory' && tool.name !== 'memory_recall')) {
        return false;
      }
      if (tool.name === CODEMODE_TOOL_NAME) return true;
      if (effectivePlanning) return isExploreSafe(tool);
      return true;
    };

    const resolveChildWorkspaceMount = (
      conversationId: Conversation['id'],
      sub: SubagentState,
    ): {
      readonly required: boolean;
      readonly mount: { projectCwd: string; mountPath: string } | undefined;
    } => {
      if (sub.workspaceMode !== 'dry_run') {
        return { required: false, mount: undefined };
      }
      if (!sub.workspaceProjectCwd) return { required: true, mount: undefined };
      const live = childMounts.get(conversationId);
      if (live && workspaces.isManagedMountPath(live.mountPath)) {
        return { required: true, mount: live };
      }
      if (sub.workspaceMountPath && workspaces.isManagedMountPath(sub.workspaceMountPath)) {
        const restored = { projectCwd: sub.workspaceProjectCwd, mountPath: sub.workspaceMountPath };
        childMounts.set(conversationId, restored);
        return { required: true, mount: restored };
      }
      return { required: true, mount: undefined };
    };

    const toolsFor = (parentPlanning: boolean, offered: readonly ToolRegistration[]) =>
      offered.filter(item => isPermittedForSubagent(parentPlanning, ctx.tool(item.name)));

    const manager = createSubagentManager({
      ctx,
      getLedger: () => ledger,
      subagentDoc: SubagentDoc,
      workspaces,
      childMounts,
      applyHostEdits,
      toolsFor,
      minWaitTimeoutMs: options.minWaitTimeoutMs,
      coalesceMs: options.coalesceMs,
    });

    const tools = createV2SubagentTools({
      ctx,
      getLedger: () => ledger,
      subagentDoc: SubagentDoc,
      manager,
      workspaces,
      applyHostEdits,
    });

    async function recordSharedWorkspaceEdits(
      sub: SubagentState,
      toolName: string,
      args: unknown,
      result: { isError?: boolean; details?: unknown },
      cwd: string | undefined,
    ): Promise<void> {
      if (!ledger || sub.workspaceMode !== 'shared') return;
      const agentId = sub.agentId;
      const ownerId = sub.parentConversationId;
      if (!agentId || !ownerId) return;

      const filePaths: string[] = [];
      if ((toolName === 'write' || toolName === 'edit') && !result.isError) {
        const rawPath = (args as { path?: unknown } | undefined)?.path;
        if (typeof rawPath === 'string' && rawPath.trim()) {
          const base = cwd ?? sub.workspaceProjectCwd;
          filePaths.push(base ? resolve(base, rawPath.trim()) : rawPath.trim());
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
      if (!ledger || sub.workspaceMode !== 'shared' || filePaths.length === 0) return;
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
        'Codex Multi-Agent V2 subagent system (spawn_agent, send_message, followup_task, wait_agent, interrupt_agent, list_agents, agent_branch) with shared workspace default, opt-in LayerFS dry_run, and durable tree mailbox.',
      api: {
        isIsolatedWorkspace: cwd => workspaces.isManagedMountPath(cwd),
        onDispatch: manager.onDispatch,
        listTasks: (ownerConversationId, opts) => manager.listTasks(ownerConversationId, opts),
        listActiveOrUnreportedTasks: (ownerConversationId, opts) =>
          ledger
            ? ledger.listActiveOrUnreportedByOwner(ownerConversationId, opts)
            : { tasks: [], total: 0 },
        listOpenTasks: (ownerConversationId, opts) =>
          ledger ? ledger.listOpenByOwner(ownerConversationId, opts) : { tasks: [], total: 0 },
        listMergeEventsByRequest: (ownerConversationId, parentRequestId) =>
          ledger ? ledger.listMergeEventsByRequest(ownerConversationId, parentRequestId) : [],
        listStagedBranchesForRequest: (ownerConversationId, parentRequestId) =>
          ledger ? ledger.listStagedBranchesByRequest(ownerConversationId, parentRequestId) : [],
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
          if (!ledger || !row || row.workspaceMode !== 'shared') return;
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
          if (!isSubagentDoc(snap) || snap.workspaceMode !== 'shared') return;
          await recordSharedFilePaths(snap, observedChanges, toolName);
        },
        async sharedChildOrigin(childNativeId) {
          if (!ledger) return undefined;
          const snap = await ctx
            .harness()
            .snapshot(SubagentDoc, childNativeId, BACKGROUND_CONTEXT)
            .catch(() => undefined);
          if (!isSubagentDoc(snap) || snap.workspaceMode !== 'shared' || !snap.agentId || !snap.parentConversationId) {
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
        getTask: (ownerConversationId, taskId) => manager.getTask(ownerConversationId, taskId),
        stopTask: (ownerConversationId, taskId) => manager.stopTask(ownerConversationId, taskId),
      } satisfies TaskApi,
      async start() {
        ledger = await openTasksLedger(ctx.directory, ctx.now);
        manager.start();
      },
      ready() {
        manager.ready();
      },
      async stop() {
        await manager.stop();
        await workspaces.cleanupAll();
        ledger?.close();
        ledger = undefined;
      },
      contributes: {
        'conversations.preResume': async () => {
          if (!ledger) throw new Error('Subagent storage unavailable');
          await migrateSubagentStorage(ctx, ledger, SubagentDoc);
          await recoverFinalizations(ledger);
          await recoverApplications(ledger);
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
            const effectivePlanning = await isEffectivelyPlanning(sub);
            const targetTool = ctx.tool(call.name);
            if (!isPermittedForSubagent(effectivePlanning, targetTool)) {
              return { block: SUBAGENT_BLOCKED };
            }
            if (isWorkspaceBoundFileTool(targetTool)) {
              const ws = resolveChildWorkspaceMount(api.conversationId, sub);
              if (ws.required && !ws.mount) {
                return { block: WORKSPACE_UNAVAILABLE };
              }
              if (ws.required && ws.mount && (call.name === 'bash' || call.name === 'process_start')) {
                const checked = isolateDryRunToolArgs(call.name, call.arguments, ws.mount);
                if (!checked.ok) {
                  return { block: checked.error };
                }
              }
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
              const effectivePlanning = await isEffectivelyPlanning(sub);
              const targetTool = ctx.tool(tool.name);
              if (!isPermittedForSubagent(effectivePlanning, targetTool)) {
                return { isError: true, output: [{ type: 'text', text: SUBAGENT_BLOCKED }] };
              }
              const ws = resolveChildWorkspaceMount(call.conversationId, sub);
              if (ws.required && !ws.mount && isWorkspaceBoundFileTool(targetTool)) {
                return { isError: true, output: [{ type: 'text', text: WORKSPACE_UNAVAILABLE }] };
              }
              const isolated = isolateDryRunToolArgs(tool.name, args, ws.mount);
              if (!isolated.ok) {
                return { isError: true, output: [{ type: 'text', text: isolated.error }] };
              }
              const effectiveArgs = isolated.args;
              const result = await tool.execute(effectiveArgs, call, callCtx);
              if (!('kind' in result)) {
                await recordSharedWorkspaceEdits(sub, tool.name, effectiveArgs, result, call.env?.cwd);
                if (result.control?.addTools?.length) {
                  const safeAdded = result.control.addTools.filter((name: string) =>
                    isPermittedForSubagent(effectivePlanning, ctx.tool(name)),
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
