import { LiveDoc, type TaskId } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT, type ModuleContext, ModuleError } from '../../runtime/module.js';
import type { AutomationsStore } from './store.js';

/**
 * Settles retired `code_dry_run` routine obligations persisted in `automation_retired_cleanup`:
 * - Withdraws ONLY queued Pi submissions matching a retired `request_id`.
 * - Marks ONLY the active run task (and its owned descendants) containing a placed retired
 *   submission for abort, preserving unrelated owner inputs in the same conversation.
 * - Clears each cleanup record only after confirmed post-resume settlement (never during pre-resume
 *   so `conversations/recovery.ts` still sees the obligation before pruning unsubmitted admissions).
 */
export async function cleanupRetiredDryRuns(
  ctx: ModuleContext,
  store: AutomationsStore,
  options: { readonly preResume: boolean; readonly isStopped?: () => boolean },
): Promise<{ readonly unresolved: boolean }> {
  const rows = store.listRetiredCleanups();
  if (rows.length === 0) return { unresolved: false };

  const harness = ctx.harness();
  const conversations = ctx.has('conversations') ? ctx.use('conversations') : undefined;
  let unresolved = false;

  const inspection = await harness.inspect(BACKGROUND_CONTEXT);

  const collectOwnedTasks = (rootTaskId: TaskId): TaskId[] => {
    const ids = new Set<TaskId>([rootTaskId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const task of inspection.tasks) {
        if (
          !ids.has(task.record.id) &&
          task.record.owner !== undefined &&
          ids.has(task.record.owner)
        ) {
          ids.add(task.record.id);
          grew = true;
        }
      }
    }
    return [...ids];
  };

  for (const row of rows) {
    if (options.isStopped?.()) return { unresolved: true };
    if (!row.requestId) {
      if (!options.preResume) store.clearRetiredCleanup(row.runId);
      continue;
    }

    const matchingSubs = inspection.submissions.filter(sub => sub.requestId === row.requestId);
    let settled = true;

    for (const sub of matchingSubs) {
      if (sub.status === 'queued') {
        await harness.abortSubmission(sub.id, BACKGROUND_CONTEXT, sub.conversationId);
        if (options.preResume) {
          settled = false;
        } else {
          const handle = await harness.submission(sub.id, BACKGROUND_CONTEXT);
          const next = await handle?.status(BACKGROUND_CONTEXT).catch(() => undefined);
          if (next && next.status !== 'done' && next.status !== 'unanswered') {
            settled = false;
          }
        }
      } else if (sub.status === 'placed') {
        const live = await harness.snapshot(LiveDoc, sub.conversationId, BACKGROUND_CONTEXT);
        if (live?.run?.inputs.includes(sub.id) && live.run.taskId !== undefined) {
          for (const taskId of collectOwnedTasks(live.run.taskId)) {
            await harness.abortTask(taskId, BACKGROUND_CONTEXT);
          }
          settled = false;
        } else {
          // Placed submission without matching live run: verify terminal status via handle.
          const handle = await harness.submission(sub.id, BACKGROUND_CONTEXT);
          const state = await handle?.status(BACKGROUND_CONTEXT).catch(() => undefined);
          if (!state || (state.status !== 'done' && state.status !== 'unanswered')) {
            settled = false;
          }
        }
      }
    }

    // Double-check via conversations API when a conversationId is known and no active inspection
    // entry matched (handles submissions already settled or held in conversation storage).
    if (settled && !options.preResume && row.conversationId && conversations) {
      try {
        const sub = await conversations.submission(row.conversationId, row.requestId);
        if (sub) {
          const state = await sub.status(BACKGROUND_CONTEXT);
          if (state.status !== 'done' && state.status !== 'unanswered') {
            await sub.abort(BACKGROUND_CONTEXT).catch(() => {});
            const after = await sub.status(BACKGROUND_CONTEXT).catch(() => undefined);
            if (!after || (after.status !== 'done' && after.status !== 'unanswered')) {
              settled = false;
            }
          }
        }
      } catch (error) {
        if (!(error instanceof ModuleError && error.code === 'unknown_conversation')) {
          settled = false;
        }
      }
    }

    if (options.preResume) {
      // Keep obligation persisted until post-resume confirms settlement and `recoverPendingAdmissions`
      // has pruned any unsubmitted admission from `Admissions`.
      continue;
    }

    if (settled) {
      store.clearRetiredCleanup(row.runId);
    } else {
      unresolved = true;
    }
  }

  return { unresolved };
}
