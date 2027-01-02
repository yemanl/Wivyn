import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import type { ModelThinkingLevel } from '@earendil-works/pi-ai';
import type {
  Agent,
  Conversation,
  ConversationDocToken,
  Submission,
  ToolRegistration,
  Tx,
} from '@earendil-works/pi-durable';
import {
  SUBAGENT_LIMITS,
  type ForkTurns,
  type SubagentIsolation,
  type ThinkingLevel,
} from '@wivyn/protocol';
import { BACKGROUND_CONTEXT, type ModuleContext } from '../../runtime/module.js';
import {
  buildInheritedContextNote,
  extractPortableForkMessages,
  FORK_FILTER_ENTRY_KIND,
  FORKED_CONTEXT_ENTRY_KIND,
  FORKED_CONTEXT_NOTE_ENTRY_KIND,
  isSameModelCompatible,
  planNativeForkPoint,
} from './fork-history.js';
import { buildFinalAnswerPayload, renderInterAgentPlainText } from './helpers.js';
import {
  deterministicUuidV5,
  type SubagentRecord,
  type TaskOrigin,
  type TasksLedger,
} from './ledger.js';
import { joinAgentPath, ROOT_AGENT_PATH } from './paths.js';
import { childInstructions, deriveShortDescription } from './prompts.js';
import {
  cleanupWorktreeSafely,
  createIsolatedWorktree,
  type WorktreeRuntimeOptions,
} from './worktree.js';

/** Independent child identity persisted in Pi Durable (`wivyn.subagent`, fork: 'initial'). */
export type SubagentState = {
  isSubagent: boolean;
  agentId: string | null;
  agentPath: string | null;
  treeId: string | null;
  parentConversationId: string | null;
  parentNativeId: number | null;
  delegatedTask: string | null;
  delegatedRequestId: string | null;
  projectCwd?: string | null;
  isolation?: SubagentIsolation;
  sourceRepoDir?: string | null;
  worktreePath?: string | null;
};

export type SpawnAgentInput = {
  agentId: string;
  childRequestId: string;
  ownerConversationId: string;
  treeId: string;
  parentAgentPath: string;
  parentNativeId: Conversation['id'];
  parentRequestId: string | null;
  outreachOrigin: TaskOrigin;
  parentAgent: Agent;
  projectCwd: string | null;
  isolation?: SubagentIsolation | undefined;
  taskName: string;
  message: string;
  forkTurns: ForkTurns;
  resolvedModel: { provider: string; modelId: string } | undefined;
  resolvedThinking: ThinkingLevel;
  parentApi?: string | undefined;
  childApi?: string | undefined;
};

export type SpawnAgentOutcome = {
  readonly record: SubagentRecord;
  readonly conversationId: string;
  readonly taskName: string;
  readonly agentPath: string;
};

export async function spawnSubagent(
  deps: {
    readonly ctx: ModuleContext;
    readonly getLedger: () => TasksLedger | undefined;
    readonly isStopped: () => boolean;
    readonly subagentDoc: ConversationDocToken<SubagentState>;
    readonly toolsFor: (offered: readonly ToolRegistration[]) => ToolRegistration[];
    readonly withOwnerLock: <T>(ownerId: string, fn: () => Promise<T>) => Promise<T>;
    readonly withAgentLock: <T>(agentId: string, fn: () => Promise<T>) => Promise<T>;
    readonly notifyDispatch: (row: SubagentRecord) => void;
    readonly notifyMailbox: (treeId: string, recipientAgentId: string) => void;
    readonly scheduleParentWake: (treeId: string) => void;
    readonly watchSubmission: (
      agentId: string,
      turnNumber: number,
      childConversationId: string,
      childRequestId: string,
      submission: Submission,
    ) => void;
    readonly worktreeOptions?: WorktreeRuntimeOptions | undefined;
  },
  input: SpawnAgentInput,
): Promise<SpawnAgentOutcome> {
  const {
    ctx,
    getLedger,
    isStopped,
    subagentDoc,
    toolsFor,
    withOwnerLock,
    withAgentLock,
    notifyDispatch,
    notifyMailbox,
    scheduleParentWake,
    watchSubmission,
    worktreeOptions,
  } = deps;
  const conversations = () => ctx.use('conversations');

  if (!getLedger()) throw new Error('Subagent ledger is not open.');

  const agentPath = joinAgentPath(input.parentAgentPath, input.taskName);
  let pendingRow!: SubagentRecord;

  await withOwnerLock(input.treeId, async () => {
    const ledger = getLedger();
    if (!ledger) throw new Error('Subagent ledger is not open.');

    const existing = ledger.get(input.agentId);
    if (existing) {
      pendingRow = existing;
      return;
    }

    const duplicate = ledger.getByPath(input.treeId, agentPath);
    if (duplicate) {
      throw new Error(
        `An agent already exists at path \`${agentPath}\` (status: ${duplicate.status}). ` +
          'Choose a different `task_name` or use `followup_task` to reuse the existing agent.',
      );
    }

    if (ledger.countActiveByTree(input.treeId) >= SUBAGENT_LIMITS.maxActiveSubagents) {
      throw new Error(
        `Agent concurrency limit reached (${SUBAGENT_LIMITS.maxActiveSubagents} active subagents). ` +
          'Wait for a running agent to finish or interrupt one before spawning another.',
      );
    }

    const description = deriveShortDescription(input.message, input.taskName);
    const isolation: SubagentIsolation = input.isolation ?? 'shared';
    pendingRow = ledger.insertPending({
      workingDir: input.projectCwd,
      isolation,
      id: input.agentId,
      treeId: input.treeId,
      ownerConversationId: input.ownerConversationId,
      agentPath,
      parentAgentPath: input.parentAgentPath,
      taskName: input.taskName,
      delegatedTask: input.message,
      delegatedRequestId: input.childRequestId,
      parentRequestId: input.parentRequestId,
      outreachOrigin: input.outreachOrigin,
      childRequestId: input.childRequestId,
      description,
      prompt: input.message,
      modelId: input.resolvedModel?.modelId ?? null,
      reasoningEffort: input.resolvedThinking,
    });
    notifyDispatch(pendingRow);
  });

  return withAgentLock(input.agentId, async () => {
    const ledger = getLedger();
    if (!ledger) throw new Error('Subagent ledger is not open.');
    const current = ledger.get(input.agentId);
    if (!current) throw new Error(`Subagent ${input.agentId} disappeared.`);
    if (current.status !== 'pending_init') {
      return {
        record: current,
        conversationId: current.childConversationId ?? input.agentId,
        taskName: current.taskName,
        agentPath: current.agentPath,
      };
    }

    let childNativeId = current.childNativeId as Conversation['id'] | null;
    let childConversationId = current.childConversationId;
    let effectiveWorkingDir = current.workingDir;
    let effectiveSourceRepoDir = current.sourceRepoDir;
    let effectiveWorktreePath = current.worktreePath;
    let effectiveBaseHead = current.worktreeBaseHead;
    let effectiveClonedDirs = current.worktreeClonedDirs;
    const persistDelegation = (forkMode: 'native' | 'portable' | 'none') => {
      const inheritedParentContext = forkMode !== 'none';
      const initMsgId = deterministicUuidV5(`new-task:${input.agentId}:1`);
      const initBatchId = deterministicUuidV5(`batch:child-turn:${input.childRequestId}`);
      const basePrompt = renderInterAgentPlainText({
        kind: 'NEW_TASK',
        taskName: input.taskName,
        senderPath: input.parentAgentPath || ROOT_AGENT_PATH,
        payload: input.message,
      });
      const taskPrompt = inheritedParentContext
        ? `${buildInheritedContextNote(input.taskName, agentPath)}\n\n${basePrompt}`
        : basePrompt;

      ledger.enqueueMailboxMessage({
        messageId: initMsgId,
        treeId: input.treeId,
        recipientAgentId: input.agentId,
        recipientPath: agentPath,
        senderAgentId: input.treeId,
        senderPath: input.parentAgentPath,
        kind: 'NEW_TASK',
        body: input.message,
        triggerTurn: true,
        wakeParent: false,
        subagentTurnNumber: 1,
        originRequestId: input.parentRequestId,
        provenanceJson: JSON.stringify({
          forkMode,
          taskId: input.agentId,
          status: 'finished',
          kind: 'subagent',
          description: current.description,
          senderPath: input.parentAgentPath,
          recipientPath: agentPath,
          messageKind: 'NEW_TASK',
          originRequestId: input.parentRequestId,
          subagentTurnNumber: 1,
        }),
        submissionId: input.childRequestId,
      });
      ledger.updateInitialSubmissionMessage(input.agentId, input.childRequestId, taskPrompt);
      ledger.createMailboxBatch({
        batchId: initBatchId,
        treeId: input.treeId,
        recipientAgentId: input.agentId,
        deliveryKind: 'child_turn',
        submissionId: input.childRequestId,
        messageIds: [initMsgId],
        renderedPayload: taskPrompt,
      });
    };
    try {
      if (current.isolation === 'worktree') {
        const existingWorktree =
          effectiveWorktreePath && (await lstat(effectiveWorktreePath).catch(() => null))?.isDirectory();
        if (!existingWorktree) {
          if (!input.projectCwd) {
            throw new Error(
              'isolation="worktree" requires a Git project directory (set working_dir or attach a Git project to the parent conversation).',
            );
          }
          const createdWorktree = await createIsolatedWorktree({
            moduleDirectory: ctx.directory,
            agentId: input.agentId,
            targetDir: input.projectCwd,
            options: worktreeOptions,
          });
          effectiveWorkingDir = createdWorktree.workingDir;
          effectiveSourceRepoDir = createdWorktree.sourceRepoDir;
          effectiveWorktreePath = createdWorktree.worktreePath;
          effectiveBaseHead = createdWorktree.baseHead;
          effectiveClonedDirs = createdWorktree.clonedDirs;
          getLedger()?.setWorktreeInfo(input.agentId, {
            workingDir: createdWorktree.workingDir,
            sourceRepoDir: createdWorktree.sourceRepoDir,
            worktreePath: createdWorktree.worktreePath,
            worktreeBaseHead: createdWorktree.baseHead,
            worktreeStatus: 'active',
            worktreeClonedDirs: createdWorktree.clonedDirs,
          });
        }
      }

      if (childNativeId === null || !childConversationId) {
        const existing = await conversations().findBackgroundChild(input.agentId);
        if (existing) {
          childNativeId = existing.nativeId;
          childConversationId = existing.conversationId;
        } else {
          const offeredTools = toolsFor(input.parentAgent.tools);
          const childCwd = effectiveWorkingDir ?? undefined;
          const childModel = input.resolvedModel ?? input.parentAgent.model;
          const instructions = childInstructions({
            taskName: input.taskName,
            agentPath,
            isolation: current.isolation,
            sourceRepoDir: effectiveSourceRepoDir,
          });

          const writeChildDocs = async (tx: Tx, native: Conversation['id']) => {
            const subDoc = await tx.doc(subagentDoc, native);
            subDoc.isSubagent = true;
            subDoc.agentId = input.agentId;
            subDoc.agentPath = agentPath;
            subDoc.treeId = input.treeId;
            subDoc.parentConversationId = input.ownerConversationId;
            subDoc.parentNativeId = input.parentNativeId as number;
            subDoc.delegatedTask = input.message;
            subDoc.delegatedRequestId = input.childRequestId;
            subDoc.projectCwd = effectiveWorkingDir;
            subDoc.isolation = current.isolation;
            subDoc.sourceRepoDir = effectiveSourceRepoDir;
            subDoc.worktreePath = effectiveWorktreePath;
            if (ctx.has('todo')) {
              await ctx.use('todo').writeInTx(tx, native, []);
            }
            return conversations().child(tx, native, {
              parent: input.ownerConversationId,
              title: current.description,
              requestId: input.childRequestId,
              message: input.message,
              backgroundTaskId: input.agentId,
              projectCwd: effectiveWorkingDir,
            });
          };

          const childAgentChange = {
            ...(childModel ? { model: childModel } : {}),
            thinkingLevel: input.resolvedThinking as ModelThinkingLevel,
            tools: offeredTools,
            modelTools: null,
            instructions,
            ...(childCwd ? { cwd: childCwd } : {}),
          };

          let createdConversationId = '';
          let created: Conversation | undefined;

          if (input.forkTurns === 'all') {
            const parentHandle = await ctx
              .harness()
              .conversation(input.parentNativeId, BACKGROUND_CONTEXT);
            const parentCompat = input.parentAgent.model
              ? { ...input.parentAgent.model, api: input.parentApi }
              : undefined;
            const childCompat = childModel ? { ...childModel, api: input.childApi } : undefined;
            const canNativeFork = isSameModelCompatible(parentCompat, childCompat);

            if (parentHandle && canNativeFork) {
              const parentView = await parentHandle.context(BACKGROUND_CONTEXT);
              const { forkAtEntryId, omitEntryIds } = planNativeForkPoint(parentView);
              if (forkAtEntryId !== undefined) {
                persistDelegation('native');
                created = await parentHandle.fork(
                  forkAtEntryId,
                  {
                    ownership: { kind: 'ownerless' },
                    agent: childAgentChange,
                    init: async (tx, native) => {
                      createdConversationId = await writeChildDocs(tx, native);
                      if (omitEntryIds.length > 0) {
                        await tx.appendEntry(native, {
                          kind: FORK_FILTER_ENTRY_KIND,
                          edits: omitEntryIds.map(target => ({ target, action: 'omit' as const })),
                          data: { omittedCount: omitEntryIds.length },
                        });
                      }
                      await tx.appendEntry(native, {
                        kind: FORKED_CONTEXT_NOTE_ENTRY_KIND,
                        data: {
                          sourceConversationId: input.ownerConversationId,
                          agentPath,
                          taskName: input.taskName,
                        },
                      });
                    },
                  },
                  BACKGROUND_CONTEXT,
                );
              }
            } else if (parentHandle && !canNativeFork) {
              const classified = await conversations().classifyNativeConversation(input.parentNativeId);
              const portableMessages = await extractPortableForkMessages(parentHandle, {
                taskName: input.taskName,
                agentPath,
                classification: classified?.classification,
                now: ctx.now(),
                includeNote: false,
              });
              persistDelegation(portableMessages.length > 0 ? 'portable' : 'none');
              created = await ctx.harness().createConversation(
                {
                  ownership: { kind: 'ownerless' },
                  agent: childAgentChange,
                  init: async (tx, native) => {
                    createdConversationId = await writeChildDocs(tx, native);
                    if (portableMessages.length > 0) {
                      await tx.appendEntry(native, {
                        kind: FORKED_CONTEXT_ENTRY_KIND,
                        model: portableMessages,
                        data: {
                          sourceConversationId: input.ownerConversationId,
                          portable: true,
                          messageCount: portableMessages.length,
                        },
                      });
                    }
                  },
                },
                BACKGROUND_CONTEXT,
              );
            }
          }

          if (!created) {
            persistDelegation('none');
            created = await ctx.harness().createConversation(
              {
                ownership: { kind: 'ownerless' },
                agent: childAgentChange,
                init: async (tx, native) => {
                  createdConversationId = await writeChildDocs(tx, native);
                },
              },
              BACKGROUND_CONTEXT,
            );
          }

          childNativeId = created.id;
          childConversationId = createdConversationId;
        }

        const postChildLedger = getLedger();
        if (!postChildLedger || isStopped()) {
          return {
            record: current,
            conversationId: childConversationId,
            taskName: current.taskName,
            agentPath: current.agentPath,
          };
        }
        postChildLedger.setChild(input.agentId, childConversationId, childNativeId);
      }

      const afterChild = getLedger()?.get(input.agentId);
      if (!afterChild || afterChild.status !== 'pending_init') {
        return {
          record: afterChild ?? current,
          conversationId: childConversationId,
          taskName: (afterChild ?? current).taskName,
          agentPath: (afterChild ?? current).agentPath,
        };
      }

      const initial = ledger.getMailboxBatchBySubmission(input.childRequestId);
      if (!initial) throw new Error('Missing durable initial delegation');
      const { renderedPayload: taskPrompt, batchId: initBatchId } = initial;

      const handle = await ctx.harness().conversation(childNativeId, BACKGROUND_CONTEXT);
      if (!handle) throw new Error('Subagent conversation is unavailable.');
      const submission = await handle.submit(
        { type: 'input', content: taskPrompt, requestId: input.childRequestId },
        BACKGROUND_CONTEXT,
      );
      const postSubmitLedger = getLedger();
      if (!postSubmitLedger || isStopped()) {
        return {
          record: afterChild,
          conversationId: childConversationId,
          taskName: afterChild.taskName,
          agentPath: afterChild.agentPath,
        };
      }
      postSubmitLedger.acknowledgeMailboxBatch(initBatchId);
      postSubmitLedger.markRunning(input.agentId, { childConversationId, childNativeId });
      const running = postSubmitLedger.get(input.agentId)!;
      notifyDispatch(running);
      watchSubmission(
        input.agentId,
        running.turnCount,
        childConversationId,
        input.childRequestId,
        submission,
      );
      return {
        record: running,
        conversationId: childConversationId,
        taskName: running.taskName,
        agentPath: running.agentPath,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const latestRow = getLedger()?.get(input.agentId) ?? current;
      const errLedger = getLedger();
      if (errLedger && !isStopped()) {
        if (!latestRow.initialized) {
          if (current.isolation === 'worktree' && effectiveWorktreePath) {
            const cleaned = await cleanupWorktreeSafely({
              sourceRepoDir: effectiveSourceRepoDir,
              worktreePath: effectiveWorktreePath,
              baseHead: effectiveBaseHead,
              clonedDirs: effectiveClonedDirs,
            }).catch(() => undefined);
            if (cleaned) {
              errLedger.setWorktreeStatus(input.agentId, cleaned.action);
            }
          }
          errLedger.failInit(input.agentId, message, false);
        } else {
          const msgId = deterministicUuidV5(`final:${latestRow.id}:${latestRow.turnCount}:${randomUUID()}`);
          const body = buildFinalAnswerPayload({ status: 'errored', error: message });
          if (
            errLedger.failTurnAndEnqueueMailbox({
              agentId: input.agentId,
              submissionId: input.childRequestId,
              error: message,
              mailboxMessageId: msgId,
              mailboxBody: body,
              provenanceJson: JSON.stringify({
                taskId: latestRow.id,
                status: 'failed',
                kind: 'subagent',
                description: latestRow.description,
                senderPath: latestRow.agentPath,
                recipientPath: latestRow.parentAgentPath,
                messageKind: 'FINAL_ANSWER',
                originRequestId: latestRow.parentRequestId,
                subagentTurnNumber: latestRow.turnCount,
              }),
              originRequestId: latestRow.parentRequestId,
            })
          ) {
            notifyMailbox(latestRow.treeId, latestRow.treeId);
            scheduleParentWake(latestRow.treeId);
          }
        }
      }
      throw error;
    }
  });
}
