import type { ReviewedTaskAdmission } from '@wivyn/contracts';
/** Object key order is transport syntax; capability ARRAY order is reviewed identity. */
export function sameTaskConfirmation(a: ReviewedTaskAdmission, b: ReviewedTaskAdmission) {
  return a.conversationId === b.conversationId && a.taskId === b.taskId && a.requestId === b.requestId && a.content === b.content && a.retryOf === b.retryOf &&
    a.budget.modelRequests === b.budget.modelRequests && a.budget.toolCalls === b.budget.toolCalls && a.budget.durationMs === b.budget.durationMs &&
    a.capabilities.length === b.capabilities.length && a.capabilities.every((v, i) => v.id === b.capabilities[i]?.id && v.label === b.capabilities[i]?.label);
}
