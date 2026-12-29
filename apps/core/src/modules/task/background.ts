import { randomBytes, randomUUID } from 'node:crypto';
import { withAbortSignal } from '@earendil-works/chord/context';
import type { ModelThinkingLevel } from '@earendil-works/pi-ai';
import {
  configure,
  type Agent,
  type Conversation,
  type ConversationDocToken,
  type SettledSubmissionRecord,
  type Submission,
  type ToolRegistration,
} from '@earendil-works/pi-durable';
import {
  SUBAGENT_LIMITS,
  type AgentMode,
  type AgentRole,
  type AgentStatus,
  type ThinkingLevel,
} from '@wivyn/protocol';
import { BACKGROUND_CONTEXT, type ModuleContext, ModuleError } from '../../runtime/module.js';
import { createSerialQueue } from '../../runtime/serial-queue.js';
import type { InternalReportMeta, LegacyReportLookup } from '../conversations/types.js';
import { extractForkedParentMessages, FORKED_CONTEXT_ENTRY_KIND } from './fork-context.js';
import {
  boundSummary,
  formatWorkspaceNotes,
  renderSubagentReport,
  reportStatusFor,
} from './helpers.js';
import {
  type SubagentRecord,
  type TaskBriefingOptions,
  type TaskOrigin,
  type TasksLedger,
  toAgentStatus,
  type WorkspaceReport,
} from './ledger.js';
import { createSubagentRecovery } from './recovery.js';
import { childInstructions, deriveShortDescription, pickNickname } from './roles.js';
import { waitForSubagents } from './wait.js';
import type { TurnWorkspaceManager, WorkspaceFileEdit, WorkspaceLease } from './workspace.js';

const STOP_DRAIN_TIMEOUT_MS = 2_000;

export type SubagentState = {
  role: AgentRole | null;
  parentConversationId: string | null;
  parentPlanning: boolean;
  /** Durable host project cwd when this child is bound to an isolated LayerFS workspace. */
  workspaceProjectCwd?: string | null;
  /** Durable LayerFS mount path when this child is bound to an isolated workspace. */
  workspaceMountPath?: string | null;
  workspaceBranch?: string | null;
};

export type SpawnAgentInput = {
  agentId: string;
  childRequestId: string;
  ownerConversationId: string;
  parentNativeId: Conversation['id'];
  parentRequestId: string | null;
  outreachOrigin: TaskOrigin;
  parentPlanning: boolean;
  parentAgent: Agent;
  projectCwd: string | null;
  role: AgentRole;
  message: string;
  forkContext: boolean;
  mode: AgentMode;
  resolvedModel: { provider: string; modelId: string } | undefined;
  resolvedThinking: ThinkingLevel;
};

export type SpawnAgentOutcome = {
  readonly record: SubagentRecord;
  readonly conversationId: string;
  readonly nickname: string;
};

type QueuedFollowUp = {
  readonly requestId: string;
  readonly message: string;
  readonly submission: Submission;
};

export { boundSummary, renderSubagentReport };

export type SubagentManagerDeps = {
  ctx: ModuleContext;
  getLedger: () => TasksLedger | undefined;
  subagentDoc: ConversationDocToken<SubagentState>;
  workspaces: TurnWorkspaceManager;
  childMounts: Map<Conversation['id'], { projectCwd: string; mountPath: string }>;
  applyHostEdits: (
    parent: string,
    rootRequestId: string | null,
    projectCwd: string,
    edits: readonly WorkspaceFileEdit[],
  ) => Promise<void>;
  toolsFor: (
    role: AgentRole,
    parentPlanning: boolean,
    offered: readonly ToolRegistration[],
  ) => ToolRegistration[];
  minWaitTimeoutMs?: number | undefined;
};

export function createSubagentManager(deps: SubagentManagerDeps) {
  const {
    ctx,
    getLedger,
    subagentDoc,
    workspaces,
    childMounts,
    applyHostEdits,
    toolsFor,
  } = deps;
  const minWaitTimeoutMs = deps.minWaitTimeoutMs ?? SUBAGENT_LIMITS.minWaitTimeoutMs;
  const conversations = () => ctx.use('conversations');

  const dispatchListeners = new Set<(task: SubagentRecord) => void>();
  function notifyDispatch(row: SubagentRecord): void {
    for (const listener of dispatchListeners) {
      try {
        listener(row);
      } catch {
        console.error('Subagent dispatch observer failed');
      }
    }
  }

  const ownerQueues = new Map<string, ReturnType<typeof createSerialQueue>>();
  const agentLocks = new Map<string, Promise<unknown>>();
  const activeWatchers = new Set<string>();
  const activeLeases = new Map<string, WorkspaceLease>();
  const pendingFollowUps = new Map<string, QueuedFollowUp[]>();
  const interruptedTurns = new Set<string>();
  const statusWaiters = new Map<string, Set<() => void>>();
  const inFlightReconciles = new Set<Promise<void>>();

  let stopController = new AbortController();
  let stopped = false;
  let unsubscribeRecovered: (() => void) | undefined;

  const modelsReady = () => !ctx.has('models') || ctx.use('models').readiness() === 'ready';

  function withOwnerLock<T>(ownerConversationId: string, fn: () => Promise<T>): Promise<T> {
    let queue = ownerQueues.get(ownerConversationId);
    if (!queue) {
      queue = createSerialQueue();
      ownerQueues.set(ownerConversationId, queue);
    }
    return queue(fn);
  }

  async function withAgentLock<T>(agentId: string, fn: () => Promise<T>): Promise<T> {
    const prev = agentLocks.get(agentId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const current = prev.then(() => gate);
    agentLocks.set(agentId, current);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (agentLocks.get(agentId) === current) agentLocks.delete(agentId);
    }
  }

  async function drainAgentLocks(): Promise<void> {
    while (agentLocks.size > 0) {
      await Promise.allSettled([...agentLocks.values()]);
    }
  }

  function notifyStatusChange(agentId: string): void {
    const waiters = statusWaiters.get(agentId);
    if (!waiters || waiters.size === 0) return;
    for (const wake of [...waiters]) {
      try {
        wake();
      } catch {
        /* ignore waiter callback errors */
      }
    }
  }

  function subscribeStatus(agentId: string, onChange: () => void): () => void {
    let set = statusWaiters.get(agentId);
    if (!set) {
      set = new Set();
      statusWaiters.set(agentId, set);
    }
    set.add(onChange);
    return () => {
      const existing = statusWaiters.get(agentId);
      if (!existing) return;
      existing.delete(onChange);
      if (existing.size === 0) statusWaiters.delete(agentId);
    };
  }

  async function releaseLeaseFor(
    agentId: string,
    childNativeId: Conversation['id'] | null,
  ): Promise<void> {
    if (childNativeId !== null) childMounts.delete(childNativeId);
    const lease = activeLeases.get(agentId);
    if (!lease) return;
    activeLeases.delete(agentId);
    await lease.release().catch(() => {});
  }

  async function deliverReportUnlocked(agentId: string): Promise<void> {
    const ledger = getLedger();
    if (!ledger || stopped) return;
    if (!modelsReady()) return;
    const row = ledger.get(agentId);
    if (!row || row.reportedAt !== null) return;
    if (row.status !== 'completed' && row.status !== 'errored') return;

    const message = renderSubagentReport(row);
    try {
      await conversations().admitInternalReport({
        conversationId: row.ownerConversationId,
        requestId: row.reportRequestId,
        message,
        report: {
          taskId: row.id,
          status: reportStatusFor(row.status),
          kind: row.role,
          description: row.description,
        },
      });
      if (!stopped) getLedger()?.markReported(row.id);
    } catch (error) {
      if (error instanceof ModuleError) {
        if (error.code === 'conversation_archived' || error.code === 'unknown_conversation') {
          if (!stopped) getLedger()?.markReported(row.id, { note: `report_skipped:${error.code}` });
          return;
        }
        if (error.code === 'agent_not_configured' || error.code === 'runtime_unavailable') {
          return;
        }
      }
      if (!stopped) {
        console.error(
          'subagent report delivery failed',
          error instanceof Error ? error.name : 'Error',
        );
      }
    }
  }

  async function finalizeLayerFSForTurn(row: SubagentRecord): Promise<WorkspaceReport | null> {
    const lease = activeLeases.get(row.id);
    if (!lease) return null;
    const applied = await lease.finalize(
      edits => applyHostEdits(row.ownerConversationId, row.parentRequestId, lease.projectCwd, edits),
      { dryRun: row.mode === 'dry_run', label: row.nickname ?? row.description },
    );
    const hasData =
      applied.changedFiles.length > 0 ||
      applied.mergedFiles.length > 0 ||
      applied.conflictFiles.length > 0 ||
      Boolean(applied.stagedBranch);
    if (!hasData) return null;
    return {
      ...(applied.changedFiles.length ? { changedFiles: applied.changedFiles } : {}),
      ...(applied.mergedFiles.length ? { mergedFiles: applied.mergedFiles } : {}),
      ...(applied.conflictFiles.length ? { conflictFiles: applied.conflictFiles } : {}),
      ...(applied.conflictDetails.length ? { conflictDetails: applied.conflictDetails } : {}),
      ...(applied.stagedBranch ? { stagedBranch: applied.stagedBranch } : {}),
      ...(applied.stagedPreview ? { stagedPreview: applied.stagedPreview } : {}),
    };
  }

  async function finalizeFromSubmissionUnlocked(
    agentId: string,
    turnNumber: number,
    childConversationId: string,
    childRequestId: string,
    outcome: SettledSubmissionRecord,
  ): Promise<void> {
    const turnKey = `${agentId}:${turnNumber}`;
    if (interruptedTurns.delete(turnKey)) return;

    const ledger = getLedger();
    if (!ledger || stopped) return;
    const current = ledger.get(agentId);
    if (!current || current.status === 'shutdown') return;
    if (current.turnCount !== turnNumber) return;
    if (current.status !== 'pending_init' && current.status !== 'running') return;

    if (outcome.status !== 'done') {
      pendingFollowUps.delete(agentId);
      if (outcome.reason === 'aborted' && ctx.has('processes')) {
        await ctx.use('processes').killForChild(childConversationId).catch(() => {});
      }
      if (stopped) return;
      const errorText = `The subagent stopped without an answer (${outcome.reason}).`;
      if (getLedger()?.fail(agentId, errorText)) {
        notifyStatusChange(agentId);
        await deliverReportUnlocked(agentId);
      }
      return;
    }

    const childResult = await conversations().requestResult(childConversationId, childRequestId);
    if (stopped) return;
    if (childResult.status !== 'answered') {
      pendingFollowUps.delete(agentId);
      const detail = childResult.truncation ? `length_${childResult.truncation}` : childResult.status;
      const errorText = `The subagent stopped without an answer (${detail}).`;
      if (getLedger()?.fail(agentId, errorText)) {
        notifyStatusChange(agentId);
        await deliverReportUnlocked(agentId);
      }
      return;
    }

    // Finalize LayerFS edits for this turn BEFORE transitioning to completed or starting a queued follow-up.
    let workspaceReport: WorkspaceReport | null = null;
    try {
      workspaceReport = await finalizeLayerFSForTurn(current);
    } catch (error) {
      pendingFollowUps.delete(agentId);
      const message = error instanceof Error ? error.message : String(error);
      if (getLedger()?.fail(agentId, `LayerFS workspace finalization failed: ${message}`)) {
        notifyStatusChange(agentId);
        await deliverReportUnlocked(agentId);
      }
      return;
    }

    // If follow-up input(s) were queued via `send_input(..., interrupt: false)`, advance immediately
    // and keep the agent `running` until the queued follow-up settles.
    const queue = pendingFollowUps.get(agentId);
    if (queue && queue.length > 0) {
      const next = queue.shift()!;
      if (queue.length === 0) pendingFollowUps.delete(agentId);
      const advanced = getLedger()?.startNewTurn(agentId, {
        childRequestId: next.requestId,
        prompt: next.message,
        allowFromRunning: true,
      });
      if (advanced) {
        watchSubmission(agentId, advanced.turnCount, childConversationId, next.requestId, next.submission);
        return;
      }
    }

    const answer =
      childResult.finalAnswer || childResult.reply || 'The subagent finished without an answer.';
    const notes = workspaceReport ? formatWorkspaceNotes(workspaceReport) : [];
    const combined = notes.length > 0 ? `${answer}\n\n${notes.join('\n\n')}` : answer;
    if (getLedger()?.complete(agentId, boundSummary(combined), workspaceReport)) {
      notifyStatusChange(agentId);
      await deliverReportUnlocked(agentId);
    }
  }

  function watchSubmission(
    agentId: string,
    turnNumber: number,
    childConversationId: string,
    childRequestId: string,
    submission: Submission,
  ): void {
    const watchKey = `${agentId}:${turnNumber}`;
    if (stopped || activeWatchers.has(watchKey)) return;
    activeWatchers.add(watchKey);
    const waitCtx = withAbortSignal(stopController.signal, BACKGROUND_CONTEXT);
    void (async () => {
      try {
        const outcome = await submission.wait(waitCtx);
        if (stopped) return;
        await withAgentLock(agentId, () =>
          finalizeFromSubmissionUnlocked(agentId, turnNumber, childConversationId, childRequestId, outcome),
        );
      } catch (error) {
        if (stopped || stopController.signal.aborted) return;
        await withAgentLock(agentId, async () => {
          if (interruptedTurns.delete(watchKey)) return;
          const ledger = getLedger();
          if (!ledger || stopped) return;
          const current = ledger.get(agentId);
          if (!current || current.turnCount !== turnNumber) return;
          if (current.status !== 'pending_init' && current.status !== 'running') return;
          pendingFollowUps.delete(agentId);
          const message = error instanceof Error ? error.message : String(error);
          if (ledger.fail(agentId, message)) {
            notifyStatusChange(agentId);
            await deliverReportUnlocked(agentId);
          }
        });
      } finally {
        activeWatchers.delete(watchKey);
      }
    })().catch(error => {
      if (!stopped) {
        console.error(
          'subagent watcher failed',
          agentId,
          error instanceof Error ? error.name : 'Error',
        );
      }
    });
  }

  async function spawn(input: SpawnAgentInput): Promise<SpawnAgentOutcome> {
    const initialLedger = getLedger();
    if (!initialLedger) throw new Error('Subagent ledger is not open.');

    const needsLayerFS = Boolean(input.projectCwd) && (input.role === 'default' || input.role === 'worker');
    if (input.mode === 'dry_run' && !needsLayerFS) {
      throw new Error('dry_run requires a default or worker agent with an attached project.');
    }

    let acquiredLease: WorkspaceLease | null = null;
    let pendingRow!: SubagentRecord;
    let nickname = '';

    await withOwnerLock(input.ownerConversationId, async () => {
      const ledger = getLedger();
      if (!ledger) throw new Error('Subagent ledger is not open.');

      const existing = ledger.get(input.agentId);
      if (existing) {
        pendingRow = existing;
        nickname = existing.nickname ?? pickNickname(ledger.usedNicknamesByOwner(input.ownerConversationId));
        return;
      }

      const openCount = ledger.countOpenByOwner(input.ownerConversationId);
      if (openCount >= SUBAGENT_LIMITS.maxThreads) {
        throw new Error(
          `Agent concurrency limit reached (${SUBAGENT_LIMITS.maxThreads} open agents). ` +
            'Call close_agent on completed or idle agents before spawning another.',
        );
      }

      if (needsLayerFS && input.projectCwd) {
        const turnKey = `${input.ownerConversationId}:${input.parentRequestId ?? 'session'}`;
        const branch = `t-${randomBytes(4).toString('hex')}`;
        acquiredLease = await workspaces.acquire({
          turnKey,
          projectCwd: input.projectCwd,
          branch,
        });
      }

      nickname = pickNickname(ledger.usedNicknamesByOwner(input.ownerConversationId));
      const description = deriveShortDescription(input.message, input.role, nickname);
      pendingRow = ledger.insertPending({
        id: input.agentId,
        ownerConversationId: input.ownerConversationId,
        parentRequestId: input.parentRequestId,
        outreachOrigin: input.outreachOrigin,
        childRequestId: input.childRequestId,
        role: input.role,
        nickname,
        description,
        prompt: input.message,
        mode: input.mode,
        modelId: input.resolvedModel?.modelId ?? null,
        thinkingLevel: input.resolvedThinking,
        workspaceProjectCwd: acquiredLease?.projectCwd ?? null,
        workspaceBranch: acquiredLease?.branch ?? null,
      });
      notifyDispatch(pendingRow);
    });

    if (acquiredLease) {
      activeLeases.set(input.agentId, acquiredLease);
    }

    return withAgentLock(input.agentId, async () => {
      const ledger = getLedger();
      if (!ledger) throw new Error('Subagent ledger is not open.');
      const current = ledger.get(input.agentId);
      if (!current) throw new Error(`Subagent ${input.agentId} disappeared.`);
      if (current.status !== 'pending_init') {
        return {
          record: current,
          conversationId: current.childConversationId ?? input.agentId,
          nickname: current.nickname ?? nickname,
        };
      }

      try {
        let childNativeId = current.childNativeId as Conversation['id'] | null;
        let childConversationId = current.childConversationId;
        const lease = activeLeases.get(input.agentId);

        if (childNativeId === null || !childConversationId) {
          const existing = await conversations().findBackgroundChild(input.agentId);
          if (existing) {
            childNativeId = existing.nativeId;
            childConversationId = existing.conversationId;
          } else {
            const forkedMessages = input.forkContext
              ? await (async () => {
                  const parentHandle = await ctx.harness().conversation(input.parentNativeId, BACKGROUND_CONTEXT);
                  if (!parentHandle) return [];
                  const classified = await conversations().classifyNativeConversation(input.parentNativeId);
                  return extractForkedParentMessages(
                    parentHandle,
                    classified?.classification.internalFeedbackEntryIds,
                  );
                })()
              : [];

            const offeredTools = toolsFor(input.role, input.parentPlanning, input.parentAgent.tools);
            const childCwd = lease?.mountPath ?? input.projectCwd ?? undefined;
            const childModel = input.resolvedModel ?? input.parentAgent.model;
            let createdConversationId = '';
            const created = await ctx.harness().createConversation(
              {
                ownership: { kind: 'ownerless' },
                agent: {
                  ...(childModel ? { model: childModel } : {}),
                  thinkingLevel: input.resolvedThinking as ModelThinkingLevel,
                  tools: offeredTools,
                  instructions: childInstructions(input.role, input.mode, Boolean(lease)),
                  ...(childCwd ? { cwd: childCwd } : {}),
                },
                init: async (tx, native) => {
                  const subDoc = await tx.doc(subagentDoc, native);
                  subDoc.role = input.role;
                  subDoc.parentConversationId = input.ownerConversationId;
                  subDoc.parentPlanning = input.parentPlanning;
                  subDoc.workspaceProjectCwd = lease?.projectCwd ?? null;
                  subDoc.workspaceBranch = lease?.branch ?? null;
                  subDoc.workspaceMountPath = lease?.mountPath ?? null;
                  createdConversationId = await conversations().child(tx, native, {
                    parent: input.ownerConversationId,
                    title: current.description,
                    requestId: input.childRequestId,
                    message: input.message,
                    backgroundTaskId: input.agentId,
                  });
                  if (forkedMessages.length > 0) {
                    await tx.appendEntry(native, {
                      kind: FORKED_CONTEXT_ENTRY_KIND,
                      model: forkedMessages,
                      data: {
                        sourceConversationId: input.ownerConversationId,
                        messageCount: forkedMessages.length,
                      },
                    });
                  }
                },
              },
              BACKGROUND_CONTEXT,
            );
            childNativeId = created.id;
            childConversationId = createdConversationId;
          }
          const postChildLedger = getLedger();
          if (!postChildLedger || stopped) {
            return { record: current, conversationId: childConversationId, nickname: current.nickname ?? nickname };
          }
          postChildLedger.setChild(input.agentId, childConversationId, childNativeId);
        }

        if (lease && childNativeId !== null) {
          childMounts.set(childNativeId, { projectCwd: lease.projectCwd, mountPath: lease.mountPath });
        }

        const afterChild = getLedger()?.get(input.agentId);
        if (!afterChild || afterChild.status !== 'pending_init') {
          return {
            record: afterChild ?? current,
            conversationId: childConversationId,
            nickname: (afterChild ?? current).nickname ?? nickname,
          };
        }

        const handle = await ctx.harness().conversation(childNativeId, BACKGROUND_CONTEXT);
        if (!handle) throw new Error('Subagent conversation is unavailable.');
        const submission = await handle.submit(
          { type: 'input', content: input.message, requestId: input.childRequestId },
          BACKGROUND_CONTEXT,
        );
        const postSubmitLedger = getLedger();
        if (!postSubmitLedger || stopped) {
          return { record: afterChild, conversationId: childConversationId, nickname: afterChild.nickname ?? nickname };
        }
        postSubmitLedger.markRunning(input.agentId, { childConversationId, childNativeId });
        const running = postSubmitLedger.get(input.agentId)!;
        notifyDispatch(running);
        watchSubmission(input.agentId, running.turnCount, childConversationId, input.childRequestId, submission);
        return {
          record: running,
          conversationId: childConversationId,
          nickname: running.nickname ?? nickname,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await releaseLeaseFor(input.agentId, (current.childNativeId as Conversation['id'] | null) ?? null);
        const errLedger = getLedger();
        if (errLedger && !stopped) {
          if (errLedger.fail(input.agentId, message)) {
            notifyStatusChange(input.agentId);
            await deliverReportUnlocked(input.agentId);
          }
        }
        throw error;
      }
    });
  }

  async function ensureLiveLeaseForResume(row: SubagentRecord): Promise<void> {
    if (!row.workspaceProjectCwd || row.role === 'explorer') return;
    if (activeLeases.has(row.id)) return;
    if (row.childNativeId === null) return;
    const childNativeId = row.childNativeId as Conversation['id'];
    const turnKey = `${row.ownerConversationId}:${row.parentRequestId ?? 'session'}`;
    const branch = `t-${randomBytes(4).toString('hex')}`;
    const lease = await workspaces.acquire({
      turnKey,
      projectCwd: row.workspaceProjectCwd,
      branch,
    });
    activeLeases.set(row.id, lease);
    childMounts.set(childNativeId, { projectCwd: lease.projectCwd, mountPath: lease.mountPath });
    await ctx.harness().commit(async tx => {
      await configure(tx, childNativeId, { cwd: lease.mountPath });
      const subDoc = await tx.doc(subagentDoc, childNativeId);
      subDoc.workspaceProjectCwd = lease.projectCwd;
      subDoc.workspaceBranch = lease.branch;
      subDoc.workspaceMountPath = lease.mountPath;
    }, BACKGROUND_CONTEXT);
    getLedger()?.setWorkspace(row.id, lease.projectCwd, lease.branch);
  }

  async function sendInput(params: {
    ownerConversationId: string;
    target: string;
    message: string;
    interrupt: boolean;
    parentPlanning: boolean;
    submissionId?: string | undefined;
  }): Promise<{ ok: true; submissionId: string } | { ok: false; error: string }> {
    const initialLedger = getLedger();
    if (!initialLedger) return { ok: false, error: 'Subagent ledger is not open.' };
    const initial = initialLedger.get(params.target);
    if (!initial || initial.ownerConversationId !== params.ownerConversationId) {
      return { ok: false, error: `Agent \`${params.target}\` not found.` };
    }

    return withAgentLock(params.target, async () => {
      const ledger = getLedger();
      if (!ledger) return { ok: false, error: 'Subagent ledger is not open.' };
      const row = ledger.get(params.target);
      if (!row || row.ownerConversationId !== params.ownerConversationId) {
        return { ok: false, error: `Agent \`${params.target}\` not found.` };
      }
      if (row.status === 'shutdown') {
        return {
          ok: false,
          error: `Agent \`${params.target}\` is shutdown. Call \`resume_agent({ id: "${params.target}" })\` first.`,
        };
      }
      if (params.parentPlanning && row.role !== 'explorer') {
        return {
          ok: false,
          error: 'Not while planning: cannot send input to non-explorer subagents until the owner starts your plan.',
        };
      }
      if (!row.childConversationId || row.childNativeId === null) {
        return { ok: false, error: `Agent \`${params.target}\` conversation is not initialized.` };
      }

      const childNativeId = row.childNativeId as Conversation['id'];
      const handle = await ctx.harness().conversation(childNativeId, BACKGROUND_CONTEXT);
      if (!handle) {
        return { ok: false, error: `Agent \`${params.target}\` conversation is unavailable.` };
      }

      const submissionId = params.submissionId ?? randomUUID();
      await conversations().appendChildRequest(row.childConversationId, {
        requestId: submissionId,
        message: params.message,
      });

      if (row.status === 'running' || row.status === 'pending_init') {
        if (params.interrupt) {
          interruptedTurns.add(`${row.id}:${row.turnCount}`);
          const queued = pendingFollowUps.get(row.id);
          pendingFollowUps.delete(row.id);
          if (queued?.length) {
            for (const item of queued) {
              await item.submission.abort(BACKGROUND_CONTEXT).catch(() => {});
            }
          }
          ledger.markInterrupted(row.id);
          await handle.abort(BACKGROUND_CONTEXT);
          await ensureLiveLeaseForResume(row);
          const submission = await handle.submit(
            { type: 'input', content: params.message, requestId: submissionId },
            BACKGROUND_CONTEXT,
          );
          const updated = ledger.startNewTurn(row.id, {
            childRequestId: submissionId,
            prompt: params.message,
          });
          if (!updated) {
            return { ok: false, error: `Failed to restart interrupted agent \`${params.target}\`.` };
          }
          watchSubmission(row.id, updated.turnCount, row.childConversationId, submissionId, submission);
          return { ok: true, submissionId };
        }

        // Running + interrupt: false -> queue follow-up behind active turn.
        const submission = await handle.submit(
          {
            type: 'input',
            content: params.message,
            requestId: submissionId,
            whenBusy: 'followUp',
            onAbort: 'keep',
          },
          BACKGROUND_CONTEXT,
        );
        const list = pendingFollowUps.get(row.id) ?? [];
        list.push({ requestId: submissionId, message: params.message, submission });
        pendingFollowUps.set(row.id, list);
        return { ok: true, submissionId };
      }

      // Idle (`completed`, `errored`, `interrupted`): submit a fresh turn preserving child history & workspace.
      await ensureLiveLeaseForResume(row);
      const submission = await handle.submit(
        { type: 'input', content: params.message, requestId: submissionId },
        BACKGROUND_CONTEXT,
      );
      const updated = ledger.startNewTurn(row.id, {
        childRequestId: submissionId,
        prompt: params.message,
      });
      if (!updated) {
        return { ok: false, error: `Agent \`${params.target}\` could not start a new turn.` };
      }
      watchSubmission(row.id, updated.turnCount, row.childConversationId, submissionId, submission);
      return { ok: true, submissionId };
    });
  }

  function waitAgents(params: {
    ownerConversationId: string;
    targets: readonly string[];
    timeoutMs?: number | undefined;
    abortSignal?: AbortSignal | undefined;
  }) {
    return waitForSubagents({
      getLedger,
      subscribeStatus,
      stopSignal: stopController.signal,
      minWaitTimeoutMs,
      ...params,
    });
  }

  async function closeAgent(
    ownerConversationId: string,
    target: string,
  ): Promise<{ ok: true; previousStatus: AgentStatus; record: SubagentRecord } | { ok: false; error: string }> {
    const initialLedger = getLedger();
    if (!initialLedger) return { ok: false, error: 'Subagent ledger is not open.' };
    const initial = initialLedger.get(target);
    if (!initial || initial.ownerConversationId !== ownerConversationId) {
      return { ok: false, error: `Agent \`${target}\` not found.` };
    }

    return withAgentLock(target, async () => {
      const ledger = getLedger();
      if (!ledger) return { ok: false, error: 'Subagent ledger is not open.' };
      const current = ledger.get(target);
      if (!current || current.ownerConversationId !== ownerConversationId) {
        return { ok: false, error: `Agent \`${target}\` not found.` };
      }

      const previousStatus = toAgentStatus(current);
      if (current.status !== 'shutdown') {
        interruptedTurns.add(`${current.id}:${current.turnCount}`);
        const queued = pendingFollowUps.get(current.id);
        pendingFollowUps.delete(current.id);
        if (queued?.length) {
          for (const item of queued) {
            await item.submission.abort(BACKGROUND_CONTEXT).catch(() => {});
          }
        }
        ledger.shutdown(target, { cleanupPending: true });
        notifyStatusChange(target);
      }

      const after = ledger.get(target)!;
      if (after.status === 'shutdown' && (after.cleanupPending || activeLeases.has(target))) {
        try {
          await recovery.cleanupShutdownAgentUnlocked(after);
        } catch (error) {
          if (!stopped) {
            console.error(
              'subagent close cleanup failed',
              target,
              error instanceof Error ? error.name : 'Error',
            );
          }
        }
      }
      return { ok: true, previousStatus, record: getLedger()?.get(target) ?? after };
    });
  }

  async function resumeAgent(params: {
    ownerConversationId: string;
    id: string;
    parentPlanning: boolean;
  }): Promise<{ ok: true; status: AgentStatus } | { ok: false; error: string }> {
    return withOwnerLock(params.ownerConversationId, async () => {
      const ledger = getLedger();
      if (!ledger) return { ok: false, error: 'Subagent ledger is not open.' };
      const row = ledger.get(params.id);
      if (!row || row.ownerConversationId !== params.ownerConversationId) {
        return { ok: false, error: `Agent \`${params.id}\` not found.` };
      }
      if (params.parentPlanning && row.role !== 'explorer') {
        return {
          ok: false,
          error: 'Not while planning: cannot resume non-explorer subagents until the owner starts your plan.',
        };
      }
      if (row.status !== 'shutdown') {
        return { ok: true, status: toAgentStatus(row) };
      }
      const openCount = ledger.countOpenByOwner(params.ownerConversationId);
      if (openCount >= SUBAGENT_LIMITS.maxThreads) {
        return {
          ok: false,
          error:
            `Agent concurrency limit reached (${SUBAGENT_LIMITS.maxThreads} open agents). ` +
            'Call close_agent on another agent before resuming.',
        };
      }

      return withAgentLock(params.id, async () => {
        const innerLedger = getLedger();
        if (!innerLedger) return { ok: false, error: 'Subagent ledger is not open.' };
        const reopened = innerLedger.reopen(params.id);
        if (!reopened) return { ok: false, error: `Agent \`${params.id}\` not found.` };
        return { ok: true, status: toAgentStatus(reopened) };
      });
    });
  }

  function listTasksForBriefing(options?: TaskBriefingOptions): SubagentRecord[] {
    const ledger = getLedger();
    if (!ledger) return [];
    return ledger.listTasksForBriefing(options);
  }

  function listTasks(ownerConversationId: string, options?: { limit?: number }): SubagentRecord[] {
    const ledger = getLedger();
    if (!ledger) return [];
    return ledger.listByOwner(ownerConversationId, options);
  }

  function getTask(ownerConversationId: string, taskId: string): SubagentRecord | undefined {
    const ledger = getLedger();
    if (!ledger) return undefined;
    const row = ledger.get(taskId);
    return row?.ownerConversationId === ownerConversationId ? row : undefined;
  }

  async function stopTask(
    ownerConversationId: string,
    taskId: string,
  ): Promise<SubagentRecord | undefined> {
    const result = await closeAgent(ownerConversationId, taskId);
    return result.ok ? result.record : undefined;
  }

  function resolveLegacyReport(_lookup: LegacyReportLookup): InternalReportMeta | undefined {
    return undefined;
  }

  const recovery = createSubagentRecovery({
    ctx,
    getLedger,
    isStopped: () => stopped,
    stopSignal: () => stopController.signal,
    modelsReady,
    activeLeases,
    withAgentLock,
    releaseLeaseFor,
    notifyStatusChange,
    deliverReportUnlocked,
    finalizeFromSubmissionUnlocked,
    watchSubmission,
  });

  function launchReconcile(label: string): Promise<void> {
    const run = (async () => {
      await conversations().recovered();
      if (stopped) return;
      await recovery.reconcileAll();
    })().catch(error => {
      if (!stopped) {
        console.error(label, error instanceof Error ? error.name : 'Error');
      }
    });
    inFlightReconciles.add(run);
    void run.finally(() => {
      inFlightReconciles.delete(run);
    });
    return run;
  }

  function start(): void {
    stopped = false;
    stopController = new AbortController();
  }

  function ready(): void {
    unsubscribeRecovered = conversations().onRecovered(() => {
      if (stopped) return;
      void launchReconcile('subagent post-recovery reconciliation failed');
    });

    if (ctx.has('models')) {
      ctx.use('models').onChange(async () => {
        if (stopped || ctx.use('models').readiness() !== 'ready') return;
        await launchReconcile('subagent model-ready reconciliation failed');
      });
    }

    void launchReconcile('subagent reconciliation failed');
  }

  async function stop(): Promise<void> {
    stopped = true;
    unsubscribeRecovered?.();
    unsubscribeRecovered = undefined;
    stopController.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>(resolve => {
      timer = setTimeout(resolve, STOP_DRAIN_TIMEOUT_MS);
      timer.unref?.();
    });
    try {
      await Promise.race([
        Promise.allSettled([...inFlightReconciles, drainAgentLocks()]),
        timeout,
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    const leases = [...activeLeases.values()];
    activeLeases.clear();
    childMounts.clear();
    pendingFollowUps.clear();
    await Promise.allSettled(leases.map(lease => lease.release()));
  }

  return {
    spawn,
    sendInput,
    waitAgents,
    closeAgent,
    resumeAgent,
    onDispatch(listener: (task: SubagentRecord) => void) {
      dispatchListeners.add(listener);
      return () => dispatchListeners.delete(listener);
    },
    listTasks,
    listTasksForBriefing,
    getTask,
    stopTask,
    resolveLegacyReport,
    prepareRecovery: () => recovery.prepareRecovery(),
    start,
    ready,
    stop,
  };
}
