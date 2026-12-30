export function taskReportKey(conversationId: string, requestId: string) {
  return `task-report:${conversationId}:${requestId}`;
}
