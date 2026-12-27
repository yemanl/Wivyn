import type { Conversation, Harness, TaskId } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT as context } from './module.js';

/**
 * Aborts all queued submissions and live tasks (plus their owned descendant tasks) for `nativeId`
 * without enabling Pi Durable scheduling (`inspect`, `abortSubmission`, and `abortTask` never call `resume()`).
 */
export async function abortConversationWhilePaused(
  harness: Harness,
  nativeId: Conversation['id'],
): Promise<void> {
  const inspection = await harness.inspect(context);
  for (const sub of inspection.submissions) {
    if (sub.conversationId === nativeId && sub.status === 'queued') {
      await harness.abortSubmission(sub.id, context, nativeId);
    }
  }
  const targetTaskIds = new Set<TaskId>();
  for (const task of inspection.tasks) {
    if (task.record.conversationId === nativeId) {
      targetTaskIds.add(task.record.id);
    }
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const task of inspection.tasks) {
      if (
        !targetTaskIds.has(task.record.id) &&
        task.record.owner !== undefined &&
        targetTaskIds.has(task.record.owner)
      ) {
        targetTaskIds.add(task.record.id);
        grew = true;
      }
    }
  }
  for (const taskId of targetTaskIds) {
    await harness.abortTask(taskId, context);
  }
}
