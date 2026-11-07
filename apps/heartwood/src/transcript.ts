import type { EntryRecord, EntryId, LiveState, SubmissionRecord } from '@earendil-works/pi-durable';
import type { JsonValue } from '@earendil-works/chord';
import { z } from 'zod';
import { ASK_LIMITS, AskSchema, TRANSCRIPT_LIMITS, type ToolContentType, type TranscriptItem, type TranscriptPage, type Turn } from '@wivyn/accord';
import { ASK_TOOL } from './core/ask.js';
import type { TurnDelta } from './core/turn-changes.js';
import { FileChangeCapture, fileDiff } from './core/file-changes.js';

type Item = TranscriptItem extends infer T ? T extends TranscriptItem ? Omit<T, 'seq'> : never : never;
type ToolItem = Extract<Item, { type: 'tool' }>;
type Block = { type: string; text?: string; thinking?: string; redacted?: boolean; id?: string; name?: string; arguments?: unknown };

/** Settled turn state of an admitted request. An aborted settlement is a cancellation, not a provider failure. */
export function turnStatus(record: SubmissionRecord | undefined): Turn['status'] {
  if (record?.type === 'input' && record.status === 'done') return 'answered';
  if (record?.type === 'input' && record.status === 'unanswered') return record.reason === 'aborted' ? 'cancelled' : 'failed';
  return 'pending';
}

const clip = (text: string) => text.slice(0, TRANSCRIPT_LIMITS.text);

/** Bound every string inside a JSON value so one huge argument (a written file) cannot blow up a page. */
function clipJson(value: unknown): JsonValue {
  if (typeof value === 'string') return clip(value);
  if (Array.isArray(value)) return value.map(clipJson);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, clipJson(inner)]));
  return typeof value === 'number' || typeof value === 'boolean' ? value : null;
}

/** Heartwood, not Pergola, decides how a tool's output reads; unknown tools fall back to json or text. */
export function contentType(name: string, details: JsonValue | null, output: string): ToolContentType {
  if (name === 'bash') return 'terminal';
  if (details && typeof details === 'object' && !Array.isArray(details) && typeof details.diff === 'string') return 'diff';
  if (name === 'read') return 'file';
  try {
    const parsed: unknown = JSON.parse(output);
    if (parsed && typeof parsed === 'object') return 'json';
  } catch { /* plain text */ }
  return 'text';
}

const AskArguments = z.object({
  question: AskSchema.shape.question,
  detail: z.string().max(ASK_LIMITS.detail).optional(),
  options: z.array(z.object({ label: z.string().trim().min(1), description: z.string().optional() })).min(2).max(4).optional(),
  allowText: z.boolean().optional(),
});

/**
 * An `ask_owner` call reads as an ask card: open while its turn waits on it, answered by its result, and cancelled
 * when it failed or its turn settled without an answer (stopped).
 */
function asAsk(tool: ToolItem, turn: Turn['status'] | undefined): Item {
  const args = AskArguments.safeParse(tool.arguments);
  if (tool.name !== ASK_TOOL || !args.success) return tool;
  const options = (args.data.options ?? []).map(option => ({ label: option.label.trim(), description: option.description ?? null }));
  const answer = tool.status === 'done' && tool.details && typeof tool.details === 'object' && !Array.isArray(tool.details) && typeof tool.details.answer === 'string' ? tool.details.answer : null;
  const ask = AskSchema.safeParse({ question: args.data.question, detail: args.data.detail ?? null, options, allowText: options.length === 0 || args.data.allowText !== false,
    status: answer !== null ? 'answered' : tool.status === 'error' || tool.status === 'done' || (turn !== undefined && turn !== 'pending') ? 'cancelled' : 'open', answer });
  return ask.success ? { type: 'ask', requestId: tool.requestId, live: tool.live, callId: tool.callId, ...ask.data } : tool;
}

const contentText = (content: string | readonly Block[]) => typeof content === 'string'
  ? content : content.map(block => block.type === 'text' ? block.text ?? '' : '[image]').join('\n');

/**
 * Projects a conversation's Rings into ordered transcript items: committed entries first, then the in-flight
 * generation and running tools from `pi.live`, marked `live`. `ledger` and `records` are the admission ledger and
 * each request's submission record, in the same order.
 */
export function projectTranscript({ entries, live, ledger, records, deltas = [] }: {
  deltas?: readonly (TurnDelta & { requestId: string })[];
  entries: readonly EntryRecord[];
  live: LiveState;
  ledger: readonly { requestId: string; message: string }[];
  records: readonly (SubmissionRecord | undefined)[];
}): { turns: Turn[]; items: TranscriptItem[] } {
  const turns = ledger.map((request, index) => ({ requestId: request.requestId, message: request.message, status: turnStatus(records[index]) }));
  const status = new Map(turns.map(turn => [turn.requestId, turn.status]));
  const requestOf = new Map<EntryId, string>();
  records.forEach((record, index) => { if (record?.type === 'input' && record.entry !== undefined) requestOf.set(record.entry, ledger[index]!.requestId); });

  const items: Item[] = [];
  const tools = new Map<string, ToolItem>();
  const capturesByCall = new Map<string, FileChangeCapture[]>();
  let current: string | null = null;
  const closeTurn = () => {
    if (!current || status.get(current) === 'pending') return;
    if (status.get(current) === 'failed') items.push({ type: 'error', requestId: current, live: false, code: 'provider_failed' });
    const delta = deltas.find(turn => turn.requestId === current);
    if (delta) {
      const incomplete = delta.incomplete || (delta.scope === 'tools' && items.some(item => item.requestId === current && item.type === 'tool' && ['write', 'edit'].includes(item.name) && item.status !== 'done'));
      if (delta.files.length || incomplete) items.push({ type: 'changes', requestId: current, live: false, files: delta.files, coverage: { scope: delta.scope, skipped: delta.skipped }, incomplete });
      return;
    }
    const files = new Map<string, FileChangeCapture>();
    let incomplete = false;
    const interrupted = new Set<string>();
    for (const item of items) {
      if (item.requestId !== current || item.type !== 'tool') continue;
      if (!['read', 'ask_owner', 'memory_read', 'memory_search', 'diagram_check', 'web_fetch', 'web_search', 'write', 'edit'].includes(item.name)) incomplete = true;
      if (item.name !== 'write' && item.name !== 'edit') continue;
      if (item.status !== 'done') { incomplete = true; continue; }
      const captures = capturesByCall.get(item.callId);
      if (!captures?.length) { incomplete = true; continue; }
      for (const capture of captures) {
        const first = files.get(capture.path);
        if (first && first.after !== capture.before) { incomplete = true; interrupted.add(capture.path); }
        files.set(capture.path, { ...capture, before: first ? first.before : capture.before });
      }
    }
    const changed: { path: string; diff: string }[] = [];
    let remaining = TRANSCRIPT_LIMITS.text;
    for (const file of files.values()) {
      if (file.before === file.after || interrupted.has(file.path)) continue;
      const diff = fileDiff(file.before, file.after);
      if (diff.length > remaining || changed.length === 200) { incomplete = true; continue; }
      remaining -= diff.length;
      changed.push({ path: file.path, diff });
    }
    if (changed.length || incomplete) items.push({ type: 'changes', requestId: current, live: false, files: changed, incomplete });
  };

  const assistant = (content: readonly Block[], aborted: boolean, isLive: boolean) => {
    for (const block of content) {
      if (block.type === 'thinking' && !block.redacted && block.thinking) items.push({ type: 'reasoning', requestId: current, live: isLive, text: clip(block.thinking) });
      else if (block.type === 'text' && block.text) items.push(aborted
        ? { type: 'partial', requestId: current, live: isLive, text: clip(block.text) }
        : { type: 'message', role: 'wivyn', requestId: current, live: isLive, text: clip(block.text) });
      else if (block.type === 'toolCall' && block.id && block.name) {
        const tool: ToolItem = { type: 'tool', requestId: current, live: isLive, callId: block.id, name: block.name, arguments: clipJson(block.arguments ?? {}),
          status: 'pending', output: '', truncated: false, details: null, contentType: contentType(block.name, null, '') };
        tools.set(block.id, tool);
        items.push(tool);
      }
    }
  };
  const settleTool = (tool: ToolItem, output: string, details: JsonValue | null, state: ToolItem['status'], isLive: boolean) => {
    tool.output = clip(output);
    tool.truncated = output.length > TRANSCRIPT_LIMITS.text;
    if (details && typeof details === 'object' && !Array.isArray(details)) {
      const { wivynFileChanges, ...publicDetails } = details;
      const captures = z.array(FileChangeCapture).safeParse(wivynFileChanges);
      if (captures.success) capturesByCall.set(tool.callId, captures.data);
      tool.details = clipJson(publicDetails);
    } else tool.details = details === null ? null : clipJson(details);
    tool.status = state;
    tool.contentType = contentType(tool.name, details, output);
    tool.live = isLive;
  };

  for (const entry of entries) {
    for (const message of entry.model ?? []) {
      if (entry.kind === 'pi.user' && message.role === 'user') {
        closeTurn();
        current = requestOf.get(entry.id) ?? null;
        const text = turns.find(turn => turn.requestId === current)?.message ?? contentText(message.content as string | Block[]);
        items.push({ type: 'message', role: 'owner', requestId: current, live: false, text: clip(text) });
      } else if (entry.kind === 'pi.assistant' && message.role === 'assistant') {
        assistant(message.content as Block[], message.stopReason === 'aborted', false);
      } else if (entry.kind === 'pi.tool-result' && message.role === 'toolResult') {
        let tool = tools.get(message.toolCallId);
        if (!tool) {
          tool = { type: 'tool', requestId: current, live: false, callId: message.toolCallId, name: message.toolName, arguments: {}, status: 'pending', output: '', truncated: false, details: null, contentType: 'text' };
          tools.set(message.toolCallId, tool);
          items.push(tool);
        }
        settleTool(tool, contentText(message.content as Block[]), (message.details ?? null) as JsonValue | null, message.isError ? 'error' : 'done', false);
      }
    }
  }
  closeTurn();

  const generation = live.generation?.message as { content?: Block[]; stopReason?: string } | undefined;
  if (generation?.content) assistant(generation.content, false, true);
  for (const slot of live.tools ?? []) {
    const tool = tools.get(slot.callId);
    // A settled slot's result entry is already projected above; only running calls are live.
    if (!tool || slot.entry !== undefined || slot.status === 'done') continue;
    settleTool(tool, slot.output ?? '', (slot.details ?? null) as JsonValue | null, slot.status, true);
  }
  return { turns, items: items.map((item, seq) => ({ ...(item.type === 'tool' ? asAsk(item, item.requestId === null ? undefined : status.get(item.requestId)) : item), seq }) as TranscriptItem) };
}

/** The newest `limit` items before the `before` cursor, and the cursor for the page older than that. */
export function transcriptPage(items: readonly TranscriptItem[], page: TranscriptPage = {}) {
  const end = Math.min(page.before ?? items.length, items.length);
  const start = Math.max(0, end - (page.limit ?? TRANSCRIPT_LIMITS.page));
  return { items: items.slice(start, end), page: { before: start > 0 ? start : null } };
}
