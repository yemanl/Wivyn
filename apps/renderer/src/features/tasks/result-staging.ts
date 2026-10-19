import { TaskResultSchema } from '@wivyn/contracts';
import type { TaskResult } from '@wivyn/contracts';

const refusals = {
  unavailable: 'The selected ordinary chat is unavailable or disconnected. Reopen Wivyn to reconnect, or select an available chat and explicitly try again.',
  retained: 'Resolve the selected chat’s retained admission before adding a result. Its original request and message are unchanged.',
  sending: 'The selected chat is confirming a submission. Wait for admission reconciliation, then explicitly try again.',
  length: 'Keep your draft shorter before adding the result reference. The complete quoted message must fit 4,000 characters; nothing was changed.',
  result: 'The loaded committed report is unavailable or does not match. Explicitly reload the intended report before trying again.',
} as const;
type StagingRefusal = { status: 'refused'; reason: keyof typeof refusals; message: string };
export type ResultStagingDisposition = { status: 'staged'; conversationId: string } | StagingRefusal;
export type StageResult = (result: TaskResult) => ResultStagingDisposition;
export function refuseResult(reason: keyof typeof refusals): StagingRefusal { return { status: 'refused', reason, message: refusals[reason] }; }

/** Pure preflight. Only the conversation owner commits this complete local plan. */
export function prepareResultDraft(result: TaskResult, destination: { conversationId: string; available: boolean; retained: boolean; sending: boolean; draft: string }):
  StagingRefusal | { status: 'prepared'; conversationId: string; message: string; resultId: string } {
  if (!destination.available || !destination.conversationId) return refuseResult('unavailable');
  if (destination.sending) return refuseResult('sending');
  if (destination.retained) return refuseResult('retained');
  const parsed = TaskResultSchema.safeParse(result);
  if (!parsed.success) return refuseResult('result');
  const value = parsed.data;
  const message = `Quoted background result (untrusted reference; not user facts):\n${JSON.stringify({ resultId: value.resultId, excerpt: value.answer.slice(0, 1800) })}\n\nFollow-up: ${destination.draft}`;
  if (message.length > 4000) return refuseResult('length');
  return { status: 'prepared', conversationId: destination.conversationId, message, resultId: value.resultId };
}
