import type { DesktopBridge, TaskBinding, TaskSummary } from '@wivyn/contracts';

type Client = Pick<DesktopBridge['proactive'], 'closeAttention'>;

/**
 * Closes a task's reminder. A close whose reply is lost keeps its request id, so pressing again is
 * the same request and the Engine records one closure. A new id is drawn only after success.
 */
export function createAttentionCloser(client: () => Client, newId: () => string = () => crypto.randomUUID()) {
  const pending = new Map<string, string>();
  return async (binding: TaskBinding): Promise<TaskSummary> => {
    const key = `${binding.conversationId}/${binding.taskId}`;
    const requestId = pending.get(key) ?? newId();
    pending.set(key, requestId);
    const summary = await client().closeAttention({ ...binding, requestId });
    pending.delete(key);
    return summary;
  };
}
