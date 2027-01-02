import './after.js';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, rename, rm, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  rewind as contract,
  ModuleError,
  REWIND_LIMITS,
  type RewindApplyResult,
  RewindApplyResultSchema,
  type RewindPreview,
  type RewindPreviewFile,
  RewindPreviewSchema,
  serve,
} from '@wivyn/protocol';
import {
  inspectFileState,
  type ObservedFileState,
  resolveObservedTargetPath,
  statesEqual,
} from '../../runtime/file-observe.js';
import { BACKGROUND_CONTEXT as context, defineModule } from '../../runtime/module.js';
import type { TurnFileRecord } from '../changes/index.js';
import {
  failedJournalError,
  type JournalStep,
  PERMANENT_RECOVERY_ERRORS,
  pruneFinishedJournalEntries,
  RewindJournalDoc,
  recoveryErrorCode,
} from './journal.js';

const FORK_SUFFIX = '（回退）';
export const forkTitle = (title: string) =>
  `${title.replace(new RegExp(`${FORK_SUFFIX}$`), '').slice(0, 100 - FORK_SUFFIX.length)}${FORK_SUFFIX}`;

export type RewindFaultPoint = 'after_journal_init' | 'after_first_file' | 'before_fork' | 'after_mind';

type EvaluatedFile = RewindPreviewFile & {
  targetBaseline: ObservedFileState;
  currentState: ObservedFileState;
};

export function rewindModule(options: { onFault?: (point: RewindFaultPoint) => Promise<void> | void } = {}) {
  return defineModule(ctx => {
    const conversations = () => ctx.use('conversations');
    const changes = () => ctx.use('changes');

    async function evaluatePlan(
      conversationId: string,
      requestId: string,
    ): Promise<{
      preview: RewindPreview;
      evaluatedFiles: EvaluatedFile[];
      sourceTitle: string;
    }> {
      await conversations().assertForkable(conversationId, requestId);
      const list = await conversations().workspaces();
      const sourceMeta = list.find(c => c.conversationId === conversationId);
      if (!sourceMeta) throw new ModuleError('unknown_conversation');

      const turns = await conversations().turns(conversationId);
      const undoneRequestList = await conversations().undoneRequestIds(conversationId, requestId);
      const undoneIds = new Set(undoneRequestList);
      const undoneTurns = undoneRequestList;
      const changeTurns = (await changes().turns(conversationId)).filter(t => undoneIds.has(t.requestId));

      const hasRunningProcesses = ctx.has('processes')
        ? ctx.use('processes').hasRunning(conversationId)
        : false;
      const hasUnknownEffects = changeTurns.some(t => t.hasUnknownEffects);

      const byPath = new Map<string, { first: TurnFileRecord; last: TurnFileRecord }>();
      for (const turn of changeTurns) {
        for (const file of turn.files) {
          const existing = byPath.get(file.path);
          if (!existing) {
            byPath.set(file.path, { first: file, last: file });
          } else {
            existing.last = file;
          }
        }
      }

      const blobs = changes().blobs();
      const evaluatedFiles: EvaluatedFile[] = [];

      for (const [filePath, { first, last }] of [...byPath.entries()].sort((a, b) =>
        a[0].localeCompare(b[0]),
      )) {
        if (evaluatedFiles.length >= REWIND_LIMITS.files) break;

        const targetBaseline = first.baseline;
        const expectedPostState = last.postState;
        const action: 'restore' | 'delete' = targetBaseline.kind === 'absent' ? 'delete' : 'restore';

        const pathCheck = await resolveObservedTargetPath(filePath, dirname(filePath));
        const current = pathCheck.forbiddenReason
          ? { state: { kind: 'untrackable', reason: pathCheck.forbiddenReason } as ObservedFileState }
          : await inspectFileState(filePath, blobs, { storeBlob: false });

        // A command earlier in the turn may already be inside the baseline. Rewind undoes what the file tools wrote, not
        // commands (the preview says so), so such a file restores like any other once it still matches its post-state.
        if (targetBaseline.kind === 'untrackable' || current.state.kind === 'untrackable') {
          evaluatedFiles.push({
            path: filePath,
            displayPath: first.displayPath,
            action,
            status: 'incomplete',
            reason: 'untrackable_path',
            targetBaseline,
            currentState: current.state,
          });
          continue;
        }

        if (targetBaseline.kind === 'file') {
          const hasBlob = Boolean(
            targetBaseline.blobHash && (await changes().readBlob(targetBaseline.blobHash)),
          );
          if (!hasBlob) {
            evaluatedFiles.push({
              path: filePath,
              displayPath: first.displayPath,
              action,
              status: 'incomplete',
              reason: 'missing_baseline',
              targetBaseline,
              currentState: current.state,
            });
            continue;
          }
        }

        // Already identical to target baseline: nothing needs to be written or deleted on disk.
        if (statesEqual(current.state, targetBaseline)) {
          continue;
        }

        if (statesEqual(current.state, expectedPostState)) {
          evaluatedFiles.push({
            path: filePath,
            displayPath: first.displayPath,
            action,
            status: 'clean',
            targetBaseline,
            currentState: current.state,
          });
        } else {
          evaluatedFiles.push({
            path: filePath,
            displayPath: first.displayPath,
            action,
            status: 'conflict',
            reason: 'external_edit',
            targetBaseline,
            currentState: current.state,
          });
        }
      }

      const tokenPayload = JSON.stringify({
        conversationId,
        requestId,
        turns: turns.map(t => [t.requestId, t.status]),
        hasUnknownEffects,
        hasRunningProcesses,
        files: evaluatedFiles.map(f => ({
          path: f.path,
          action: f.action,
          status: f.status,
          reason: f.reason ?? null,
          current: f.currentState,
          target: f.targetBaseline,
        })),
      });
      const previewToken = createHash('sha256').update(tokenPayload).digest('hex').slice(0, 32);

      const preview = RewindPreviewSchema.parse({
        conversationId,
        requestId,
        previewToken,
        undoneTurns: undoneTurns.length,
        files: evaluatedFiles.map(({ targetBaseline: _tb, currentState: _cs, ...publicFile }) => publicFile),
        hasUnknownEffects,
        hasRunningProcesses,
      });

      return { preview, evaluatedFiles, sourceTitle: sourceMeta.title };
    }

    async function applySingleStep(step: JournalStep): Promise<void> {
      const resolved = await resolveObservedTargetPath(step.path, dirname(step.path));
      if (resolved.forbiddenReason || resolved.path !== step.path) {
        throw new ModuleError('untrackable_rewind_path');
      }

      const existingStat = await lstat(step.path).catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') return null;
        throw err;
      });
      if (existingStat && (existingStat.isSymbolicLink() || existingStat.isDirectory())) {
        throw new ModuleError('untrackable_rewind_path');
      }

      const current = await inspectFileState(step.path, changes().blobs(), { storeBlob: false });
      if (current.state.kind === 'untrackable') {
        throw new ModuleError('untrackable_rewind_path');
      }

      // Idempotent crash recovery: if the disk write/delete already landed before the journal step commit,
      // treat the step as applied without failing or re-mutating disk.
      if (step.action === 'delete') {
        if (current.state.kind === 'absent') {
          return;
        }
        if (step.expectedCurrent && !statesEqual(current.state, step.expectedCurrent)) {
          throw new ModuleError('rewind_disk_state_changed');
        }
        await unlink(step.path);
        return;
      }

      if (!step.blobHash) throw new ModuleError('missing_baseline_blob');
      const mode = step.mode ?? 0o644;
      if (
        current.state.kind === 'file' &&
        current.state.sha256 === step.blobHash &&
        current.state.mode === mode
      ) {
        return;
      }
      if (step.expectedCurrent && !statesEqual(current.state, step.expectedCurrent)) {
        throw new ModuleError('rewind_disk_state_changed');
      }

      const bytes = await changes().readBlob(step.blobHash);
      if (!bytes) throw new ModuleError('missing_baseline_blob');

      const parentDir = dirname(step.path);
      await mkdir(parentDir, { recursive: true });
      const tempPath = join(parentDir, `.wivyn-rewind-${randomUUID()}.tmp`);

      const handle = await open(tempPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, mode);
      try {
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
      try {
        await chmod(tempPath, mode);
        await rename(tempPath, step.path);
      } catch (err) {
        await rm(tempPath, { force: true }).catch(() => {});
        throw err;
      }
    }

    async function convergeFailedJournal(operationId: string, error: unknown): Promise<void> {
      const reason = recoveryErrorCode(error);
      await ctx.harness().commit(async tx => {
        const doc = await tx.doc(RewindJournalDoc);
        const target = doc.entries.find(e => e.operationId === operationId);
        if (target?.status !== 'pending') return;
        // Never leave unapplied blind disk writes armed across an open session where the owner may keep editing,
        // and never retry permanent errors forever. Only pure post-disk DB/mind steps with transient failures retry.
        const hasUnappliedFileSteps = target.steps.some(step => !step.applied);
        if (hasUnappliedFileSteps || PERMANENT_RECOVERY_ERRORS.has(reason)) {
          target.status = 'failed';
          target.failedReason = reason;
          pruneFinishedJournalEntries(doc.entries, target.operationId);
        }
      }, context);
    }

    async function driveJournalToCompletion(
      operationId: string,
      injectFaults: boolean,
    ): Promise<RewindApplyResult> {
      const snapshot = await ctx.harness().snapshot(RewindJournalDoc, context);
      const initial = snapshot?.entries.find(e => e.operationId === operationId);
      if (!initial) throw new ModuleError('unknown_rewind_operation');
      if (initial.status === 'failed') {
        throw failedJournalError(initial.failedReason);
      }
      if (initial.status === 'completed') {
        return RewindApplyResultSchema.parse({
          operationId: initial.operationId,
          forkedConversationId: initial.forkedConversationId,
          restored: initial.restored,
          deleted: initial.deleted,
          skipped: initial.skipped,
        });
      }

      if (injectFaults) await options.onFault?.('after_journal_init');

      for (let i = 0; i < initial.steps.length; i++) {
        const freshDoc = await ctx.harness().snapshot(RewindJournalDoc, context);
        const currentEntry = freshDoc?.entries.find(e => e.operationId === operationId);
        if (!currentEntry) throw new Error(`missing_rewind_journal_entry:${operationId}`);
        const step = currentEntry.steps[i]!;
        if (!step.applied) {
          try {
            await applySingleStep(step);
            await ctx.harness().commit(async tx => {
              const doc = await tx.doc(RewindJournalDoc);
              const target = doc.entries.find(e => e.operationId === operationId);
              if (!target || target.steps[i]?.applied) return;
              target.steps[i]!.applied = true;
              if (step.action === 'restore') target.restored.push(step.path);
              else target.deleted.push(step.path);
            }, context);
          } catch (error) {
            await convergeFailedJournal(operationId, error);
            throw error;
          }
        }
        if (injectFaults && i === 0) {
          await options.onFault?.('after_first_file');
        }
      }

      if (injectFaults) await options.onFault?.('before_fork');

      try {
        await conversations().forkUnlocked({
          conversationId: initial.conversationId,
          requestId: initial.requestId,
          title: initial.forkTitle,
          forkConversationId: initial.forkedConversationId,
          select: true,
        });
      } catch (error) {
        await convergeFailedJournal(operationId, error);
        throw error;
      }

      const handlers = ctx.contributions('rewind.after');
      for (let index = initial.afterApplied; index < handlers.length; index++) {
        try {
          await handlers[index]!({
            operationId: initial.operationId,
            conversationId: initial.conversationId,
            forkedConversationId: initial.forkedConversationId,
            turns: initial.undoneTurns,
            mode: initial.eraseMind ? 'erase' : 'remember',
          });
        } catch (error) {
          await convergeFailedJournal(operationId, error);
          throw error;
        }
        if (injectFaults) await options.onFault?.('after_mind');
        await ctx.harness().commit(async tx => {
          const doc = await tx.doc(RewindJournalDoc);
          doc.entries.find(entry => entry.operationId === operationId)!.afterApplied = index + 1;
        }, context);
      }

      let finalResult!: RewindApplyResult;
      await ctx.harness().commit(async tx => {
        const doc = await tx.doc(RewindJournalDoc);
        const target = doc.entries.find(e => e.operationId === operationId)!;
        target.status = 'completed';
        finalResult = RewindApplyResultSchema.parse({
          operationId: target.operationId,
          forkedConversationId: target.forkedConversationId,
          restored: [...target.restored],
          deleted: [...target.deleted],
          skipped: [...target.skipped],
        });
        pruneFinishedJournalEntries(doc.entries, operationId);
      }, context);

      return finalResult;
    }

    return {
      name: 'rewind',
      description:
        'Safe conversation and file rewind with post-state conflict detection and crash-recoverable apply journal.',
      contributes: {
        'changes.referencedBlobs': async () => {
          const journal = await ctx.harness().snapshot(RewindJournalDoc, context);
          const refs = new Set<string>();
          for (const entry of journal?.entries ?? []) {
            if (entry.status !== 'pending') continue;
            for (const step of entry.steps) {
              if (step.blobHash) refs.add(step.blobHash);
            }
          }
          return refs;
        },
      },
      methods: serve(contract, {
        async preview({ conversationId, requestId }) {
          const { preview } = await evaluatePlan(conversationId, requestId);
          return preview;
        },

        apply: input =>
          conversations().withMutationLock(async () => {
            // 1. Idempotent replay check on `operationId` (including recovering an interrupted run with the same ID).
            const existingJournal = (await ctx.harness().snapshot(RewindJournalDoc, context))?.entries.find(
              e => e.operationId === input.operationId,
            );
            if (existingJournal) {
              if (
                existingJournal.conversationId !== input.conversationId ||
                existingJournal.requestId !== input.requestId ||
                existingJournal.mode !== input.mode ||
                existingJournal.eraseMind !== (input.eraseMind ?? false)
              ) {
                throw new ModuleError('operation_id_conflict');
              }
              if (existingJournal.status === 'completed') {
                return RewindApplyResultSchema.parse({
                  operationId: existingJournal.operationId,
                  forkedConversationId: existingJournal.forkedConversationId,
                  restored: existingJournal.restored,
                  deleted: existingJournal.deleted,
                  skipped: existingJournal.skipped,
                });
              }
              if (existingJournal.status === 'failed') {
                throw failedJournalError(existingJournal.failedReason);
              }
              const pendingPaths = existingJournal.steps.map(s => s.path);
              return changes().withPathLocks(pendingPaths, () =>
                driveJournalToCompletion(input.operationId, false),
              );
            }

            // 2. Preliminary plan check to gather candidate paths, then re-evaluate under cross-conversation path locks!
            const initialPlan = await evaluatePlan(input.conversationId, input.requestId);
            const candidatePaths = initialPlan.evaluatedFiles.map(f => f.path);

            return changes().withPathLocks(candidatePaths, async () => {
              const verified = await evaluatePlan(input.conversationId, input.requestId);
              if (verified.preview.previewToken !== input.previewToken) {
                throw new ModuleError('stale_preview');
              }

              const steps: JournalStep[] = [];
              const skipped: string[] = [];

              if (input.mode === 'conversation_and_files') {
                const decisions = input.conflictDecisions ?? {};
                for (const file of verified.evaluatedFiles) {
                  if (file.status === 'incomplete') {
                    // Incomplete baselines can NEVER be restored; record honestly as skipped.
                    skipped.push(file.path);
                    continue;
                  }
                  if (file.status === 'conflict') {
                    const decision = decisions[file.path];
                    if (!decision) throw new ModuleError('unresolved_conflicts');
                    if (decision === 'skip') {
                      skipped.push(file.path);
                      continue;
                    }
                  }
                  if (file.action === 'delete') {
                    steps.push({
                      path: file.path,
                      action: 'delete',
                      expectedCurrent: structuredClone(file.currentState),
                      applied: false,
                    });
                  } else if (file.targetBaseline.kind === 'file' && file.targetBaseline.blobHash) {
                    steps.push({
                      path: file.path,
                      action: 'restore',
                      blobHash: file.targetBaseline.blobHash,
                      mode: file.targetBaseline.mode,
                      expectedCurrent: structuredClone(file.currentState),
                      applied: false,
                    });
                  } else {
                    skipped.push(file.path);
                  }
                }
              }

              const forkedConversationId = randomUUID();
              const title = forkTitle(verified.sourceTitle);

              const undoneTurns = (
                await conversations().undoneRequestIds(input.conversationId, input.requestId)
              ).map(turnRequestId => ({ conversationId: input.conversationId, requestId: turnRequestId }));
              await ctx.harness().commit(async tx => {
                const doc = await tx.doc(RewindJournalDoc);
                doc.entries.push({
                  operationId: input.operationId,
                  conversationId: input.conversationId,
                  requestId: input.requestId,
                  forkTitle: title,
                  forkedConversationId,
                  mode: input.mode,
                  eraseMind: input.eraseMind ?? false,
                  undoneTurns,
                  afterApplied: 0,
                  steps,
                  restored: [],
                  deleted: [],
                  skipped,
                  status: 'pending',
                });
              }, context);

              return driveJournalToCompletion(input.operationId, true);
            });
          }),
      }),

      /**
       * Runs strictly BEFORE `conversations.ready()` calls `harness().resume()` (guaranteed by module install order),
       * completing any unfinished `rewind.apply` journal from an earlier crash before tasks resume.
       */
      async ready() {
        const journal = await ctx.harness().snapshot(RewindJournalDoc, context);
        const pending = (journal?.entries ?? []).filter(e => e.status === 'pending');
        for (const entry of pending) {
          try {
            await conversations().withMutationLock(() =>
              changes().withPathLocks(
                entry.steps.map(s => s.path),
                () => driveJournalToCompletion(entry.operationId, false),
              ),
            );
          } catch (error) {
            const reason = recoveryErrorCode(error);
            console.error('rewind recovery failed', entry.operationId, reason);
            await convergeFailedJournal(entry.operationId, error);
          }
        }
      },
    };
  });
}

export default rewindModule();
