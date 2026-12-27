import { createHash } from 'node:crypto';
import {
  AssistantEntry,
  type Conversation,
  type ConversationView,
  type LiveState,
  type SubmissionId,
  ToolResultEntry,
} from '@earendil-works/pi-durable';
import type { Context } from '@earendil-works/chord/context';
import { ACTIVITY_LIMITS, ActivityProjectionSchema, ActivityToolNameSchema, type ActivityProjection, type ActivityTool } from '@wivyn/protocol';
import { assistantTruncation } from '../../runtime/completion-errors.js';

const opaque = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 32);
// Any Module may register a tool, so the stream shows every well-formed name and masks the rest.
const name = (value: string): ActivityTool['name'] => ActivityToolNameSchema.safeParse(value).success ? value : 'tool';

/** Defense in depth for visible answer text; never run this over reasoning, tool output or diagnostics. */
export function publicText(value: string, secrets: readonly string[] = []) {
  let text = value;
  for (const secret of secrets) if (secret) {
    text = text.split(secret).join('[redacted]');
    // A streaming frame may end halfway through a known credential or root.
    for (let size = Math.min(secret.length - 1, text.length); size > 0; size--) {
      if (text.endsWith(secret.slice(0, size))) { text = `${text.slice(0, -size)}[redacted]`; break; }
    }
  }
  text = text.replace(/\b(?:Bearer\s+\S+|sk-[\w-]+|(?:api[_-]?key|password|token|secret)\s*[:=]\s*[^\s,;]+)/gi, '[redacted]')
    .replace(/(?:https?:\/\/[^\s<>"']+|(?:[A-Za-z]:[\\/]|\\\\|\/)[^\s<>"']+)/g, '[redacted]')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '');
  return { text: text.slice(0, ACTIVITY_LIMITS.text), truncated: text.length > ACTIVITY_LIMITS.text };
}

export type ProjectionSource = {
  conversation: Conversation;
  /** Engine-resolved public UUID; callers must verify the native/public mapping before attachment. */
  conversationId: string;
  /** Engine admission ledger, newest window last. Never accept request IDs from the renderer. */
  recentRequestIds: () => Promise<readonly string[]>;
  /** Engine-known credentials/roots to redact if echoed in visible assistant text. Never serialized. */
  secrets: readonly string[];
};

export async function projectActivity(source: ProjectionSource, view: ConversationView, context: Context): Promise<ActivityProjection> {
  if (view.conversation.id !== source.conversation.id) throw new Error('Activity conversation mismatch');
  const live = (view.docs['pi.live'] ?? {}) as LiveState;
  const allRequests = await source.recentRequestIds();
  const ids = allRequests.slice(-ACTIVITY_LIMITS.requests);
  const bySubmissionId = new Map<SubmissionId, string>();
  const runInputs = live.run?.inputs;
  let activeRequestId: string | undefined;
  const requests = await source.conversation.commit(async tx => {
    const projected = await Promise.all(ids.map(async requestId => {
      const record = await tx.submissionByRequest(source.conversation.id, requestId);
      if (record?.type === 'input') bySubmissionId.set(record.id, requestId);
      if (record?.type !== 'input' || record.status === 'queued' || record.status === 'placed') return { requestId, status: 'pending' as const };
      if (record.status === 'done') {
        // A newer submission receipt must never promote text absent from this exact watch frame.
        let answer = view.entries.find(entry => entry.id === record.answer && AssistantEntry.is(entry));
        // Compaction/reset can remove an older answer from the active view, but not its durable entry.
        if (!answer && view.entries.some(entry => entry.id >= record.answer)) answer = await tx.entry(record.answer);
        if (!answer || !AssistantEntry.is(answer) || answer.conversationId !== source.conversation.id) return { requestId, status: 'pending' as const };
        if (assistantTruncation(answer)) {
          return { requestId, status: 'failed' as const, code: 'execution_failed' as const };
        }
        const text = answer.model?.flatMap(message => message.role === 'assistant'
          ? message.content.flatMap(block => block.type === 'text' ? [block.text] : []) : []).join('\n') ?? '';
        return { requestId, status: 'committed' as const, answer: publicText(text, source.secrets) };
      }
      if (live.run?.inputs.includes(record.id)) return { requestId, status: 'pending' as const };
      return record.reason === 'aborted' ? { requestId, status: 'cancelled' as const }
        : { requestId, status: 'failed' as const, code: 'execution_failed' as const };
    }));

    // Resolve the active submission independently of the bounded 16-request history window.
    if (runInputs?.length) {
      const knownRequestIds = new Set(allRequests);
      for (let i = runInputs.length - 1; i >= 0; i--) {
        const subId = runInputs[i]!;
        const matched = bySubmissionId.get(subId);
        if (matched) {
          activeRequestId = matched;
          break;
        }
        if (typeof tx.submission === 'function') {
          const record = await tx.submission(subId);
          if (
            record?.type === 'input' &&
            record.conversationId === source.conversation.id &&
            record.requestId &&
            knownRequestIds.has(record.requestId)
          ) {
            activeRequestId = record.requestId;
            break;
          }
        }
      }
      if (!activeRequestId && allRequests.length > ids.length) {
        const older = allRequests.slice(0, allRequests.length - ids.length);
        for (let i = older.length - 1; i >= 0; i--) {
          const requestId = older[i]!;
          const record = await tx.submissionByRequest(source.conversation.id, requestId);
          if (record?.type === 'input') bySubmissionId.set(record.id, requestId);
        }
        for (let i = runInputs.length - 1; i >= 0; i--) {
          const matched = bySubmissionId.get(runInputs[i]!);
          if (matched) {
            activeRequestId = matched;
            break;
          }
        }
      }
    }

    return projected;
  }, context);
  const completed: ActivityTool[] = [];
  let toolCount = 0;
  // Retain only bounded recent tool results; ignore their contents, args and diagnostics entirely.
  for (let i = view.entries.length - 1; i >= 0 && toolCount < ACTIVITY_LIMITS.tools; i--) {
    const entry = view.entries[i]!;
    if (!ToolResultEntry.is(entry)) continue;
    for (const message of entry.model ?? []) if (message.role === 'toolResult') {
      const id = opaque(`task:${entry.byTaskId ?? `entry:${entry.id}`}`);
      completed.push({ id, name: name(message.toolName), status: message.isError ? 'failed' : 'completed' });
      toolCount++;
    }
  }
  const tools = new Map(completed.reverse().map(tool => [tool.id, tool]));
  const slots = [...(live.tools ?? []), ...(live.nestedTools ?? [])];
  for (const slot of slots.slice(-ACTIVITY_LIMITS.tools)) {
    const entryId = 'entry' in slot ? slot.entry : undefined;
    const id = opaque(slot.taskId === undefined ? `entry:${entryId ?? ''}:call:${slot.callId}:run:${live.run?.taskId}` : `task:${slot.taskId}`);
    const result = entryId === undefined ? undefined : view.entries.find(entry => entry.id === entryId);
    const failed = result?.model?.some(message => message.role === 'toolResult' && message.isError);
    const summary = 'summary' in slot ? slot.summary : undefined;
    const status = slot.status === 'sleeping' || slot.status === 'waiting' ? 'running' : slot.status;
    tools.delete(id);
    tools.set(id, { id, name: name(slot.name), status: status !== 'done' ? status
      : failed || summary?.isError ? 'failed' : result || summary ? 'completed' : 'unavailable' });
  }
  const partial = live.run && live.generation?.message?.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n');
  const pending = requests.some(request => request.status === 'pending');
  const status = live.run ? live.generation?.retry ? 'retrying' : slots.some(slot => slot.status !== 'done') ? 'tools' : 'running'
    : pending ? 'queued' : requests.at(-1)?.status === 'failed' ? 'failed' : requests.at(-1)?.status === 'cancelled' ? 'cancelled' : 'idle';
  return ActivityProjectionSchema.parse({ status, provisional: partial ? publicText(partial, source.secrets) : null,
    ...(activeRequestId ? { activeRequestId } : {}),
    tools: [...tools.values()].slice(-ACTIVITY_LIMITS.tools), requests,
    windowed: allRequests.length > ids.length || toolCount >= ACTIVITY_LIMITS.tools || slots.length > ACTIVITY_LIMITS.tools });
}
