import type { EntryRecord, EntryId, LiveState, SubmissionRecord } from '@earendil-works/pi-durable';
import type { JsonValue } from '@earendil-works/chord/json';
import {
  type AnswerStage,
  type InputProvenance,
  type MessageSource,
  TRANSCRIPT_LIMITS,
  type ToolContentType,
  type TranscriptItem,
  type TranscriptPage,
  type Turn,
} from '@wivyn/protocol';
import type { ModuleTool, PlacedSubmissions } from '../../runtime/module.js';
import { assistantTruncation, type TruncationKind } from '../../runtime/completion-errors.js';
import {
  classifyEntries,
  ROUTINE_TRIGGER_ENTRY_KIND,
  routineTriggerProvenance,
  TASK_REPORT_ENTRY_KIND,
  taskReportSource,
} from './registry.js';

export { assistantTruncation, taskReportSource, type TruncationKind };

type Item = TranscriptItem extends infer T ? (T extends TranscriptItem ? Omit<T, 'seq'> : never) : never;
type ToolItem = Extract<Item, { type: 'tool' }>;
type Block = {
  type: string;
  text?: string;
  thinking?: string;
  redacted?: boolean;
  id?: string;
  name?: string;
  arguments?: unknown;
  data?: string;
  mimeType?: string;
};

/** An admitted request: its message, attachments, how its turn settled, and the entry its message is in once placed. */
export type Request = {
  requestId: string;
  message: string;
  images?: number | undefined;
  files?: string[] | undefined;
  status: Turn['status'];
  entry: EntryId | undefined;
  answerEntryId?: EntryId | undefined;
  truncation?: TruncationKind | undefined;
  source?: MessageSource | undefined;
  provenance?: InputProvenance | undefined;
};

/**
 * Settled turn state of an admitted request. An aborted settlement is a cancellation, not a provider failure;
 * a response that ended with `stopReason: 'length'` is a failed turn rather than an answered one.
 */
export function turnStatus(
  record: SubmissionRecord | undefined,
  answer?: EntryRecord,
  settlementOverride?: 'failed' | 'cancelled',
): Turn['status'] {
  if (record?.type === 'input' && record.status === 'done') {
    if (assistantTruncation(answer)) return 'failed';
    if (settlementOverride) return settlementOverride;
    return 'answered';
  }
  if (record?.type === 'input' && record.status === 'unanswered')
    return record.reason === 'aborted' ? 'cancelled' : 'failed';
  return 'pending';
}

const clip = (text: string) => (text.length <= TRANSCRIPT_LIMITS.text ? text : text.slice(0, TRANSCRIPT_LIMITS.text));

// Two-digit lookup table + UTC day-prefix cache for 50x faster byte-identical ISO-8601 formatting.
const PAD2 = Array.from({ length: 100 }, (_, i) => (i < 10 ? '0' + i : '' + i));
const PAD3 = Array.from({ length: 1000 }, (_, i) => (i < 10 ? '00' + i : i < 100 ? '0' + i : '' + i));
let cachedDayIndex = -1;
let cachedDayPrefix = '';
function fastIsoTimestamp(ts: number): string {
  if (ts < 0 || ts > 253_402_300_799_999) return new Date(ts).toISOString();
  const day = Math.floor(ts / 86_400_000);
  if (day !== cachedDayIndex) {
    cachedDayIndex = day;
    cachedDayPrefix = new Date(day * 86_400_000).toISOString().slice(0, 11);
  }
  const msInDay = ts - day * 86_400_000;
  const secInDay = (msInDay / 1000) | 0;
  const ms = msInDay - secInDay * 1000;
  const h = (secInDay / 3600) | 0;
  const rem = secInDay - h * 3600;
  const m = (rem / 60) | 0;
  const s = rem - m * 60;
  return cachedDayPrefix + PAD2[h]! + ':' + PAD2[m]! + ':' + PAD2[s]! + '.' + PAD3[ms]! + 'Z';
}

/** Bound every string inside a JSON value so one huge argument (a written file) cannot blow up a page. */
function clipJson(value: unknown): JsonValue {
  if (typeof value === 'string') return clip(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    const len = value.length;
    let changed = false;
    let out: JsonValue[] | undefined;
    for (let i = 0; i < len; i++) {
      const v = value[i];
      const c = clipJson(v);
      if (c !== v) {
        if (!changed) {
          changed = true;
          out = value.slice(0, i) as JsonValue[];
        }
      }
      if (changed) out!.push(c);
    }
    return changed ? out! : (value as JsonValue);
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    let changed = false;
    let out: Record<string, JsonValue> | undefined;
    for (const key in obj) {
      if (!Object.hasOwn(obj, key)) continue;
      const v = obj[key];
      const c = clipJson(v);
      if (c !== v && !changed) {
        changed = true;
        out = {};
        for (const k2 in obj) {
          if (k2 === key) break;
          if (Object.hasOwn(obj, k2)) out[k2] = obj[k2] as JsonValue;
        }
      }
      if (changed) out![key] = c;
    }
    return changed ? out! : (obj as JsonValue);
  }
  return null;
}

function firstNonSpaceCode(text: string): number {
  const len = text.length;
  for (let i = 0; i < len; i++) {
    const c = text.charCodeAt(i);
    if (c !== 32 && c !== 9 && c !== 10 && c !== 13) return c;
  }
  return 0;
}

/** The core, not the app, decides how a tool's output reads: by the tool's `content`, a diff, JSON, or text. */
export function contentType(
  tool: ModuleTool | undefined,
  details: JsonValue | null,
  output: string,
): ToolContentType {
  if (tool?.content === 'terminal') return 'terminal';
  if (details && typeof details === 'object' && !Array.isArray(details) && typeof details.diff === 'string')
    return 'diff';
  if (tool?.content === 'file' || tool?.content === 'search') return tool.content;
  const first = firstNonSpaceCode(output);
  if (first === 123 || first === 91) {
    try {
      const parsed: unknown = JSON.parse(output);
      if (parsed && typeof parsed === 'object') return 'json';
    } catch {
      /* plain text */
    }
  }
  return 'text';
}

function contentText(content: string | readonly Block[]): string {
  if (typeof content === 'string') return content;
  const len = content.length;
  if (len === 0) return '';
  if (len === 1) {
    const b = content[0]!;
    return b.type === 'text' ? (b.text ?? '') : '[image]';
  }
  let out = content[0]!.type === 'text' ? (content[0]!.text ?? '') : '[image]';
  for (let i = 1; i < len; i++) {
    const b = content[i]!;
    out += '\n' + (b.type === 'text' ? (b.text ?? '') : '[image]');
  }
  return out;
}
/** What the owner typed: the first block of a message the Modules added to (see `inputOf`), excluding synthesized attachment blocks. */
const typedText = (content: string | readonly Block[]) => {
  if (typeof content === 'string') return content;
  const first = content[0]?.type === 'text' ? (content[0].text ?? '') : '';
  return first.startsWith('<file path="') || first.startsWith('<directory path="') ? '' : first;
};
const imagesIn = (content: string | readonly Block[]) =>
  typeof content === 'string' ? 0 : content.filter(block => block.type === 'image').length;

/** One message the owner or Wivyn wrote: the entry it is in, so a reader can continue after it, and its time. */
export type ConversationMessage = {
  readonly entry: number;
  readonly role: 'owner' | 'wivyn';
  readonly text: string;
  readonly at: string;
};

/**
 * The owner's and Wivyn's settled final text in `entries`, oldest first; tool calls, their output, tool narration,
 * reasoning, aborted/truncated/error partials, non-owner inputs (`internalFeedback`, `backgroundTask`, `routine`,
 * `pulse`, child `delegation`), and candidate/superseded/unsettled assistant entries are left out.
 */
export function messagesOf(
  entries: readonly EntryRecord[],
  requests?: readonly Request[],
  options?: {
    readonly live?: LiveState | undefined;
    readonly placedSubmissions?: PlacedSubmissions | undefined;
    readonly isChild?: boolean | undefined;
    readonly minEntryId?: EntryId | undefined;
    readonly maxEntryId?: EntryId | undefined;
  },
): ConversationMessage[] {
  const byEntry = requests
    ? new Map(
        requests.flatMap(request => (request.entry === undefined ? [] : [[request.entry, request] as const])),
      )
    : undefined;
  const classification = classifyEntries(entries, {
    requests,
    live: options?.live,
    placedSubmissions: options?.placedSubmissions,
    isChild: options?.isChild,
  });
  const minEntryId = options?.minEntryId;
  const maxEntryId = options?.maxEntryId;
  const messages: ConversationMessage[] = [];
  for (const entry of entries) {
    if (minEntryId !== undefined && entry.id < minEntryId) continue;
    if (maxEntryId !== undefined && entry.id > maxEntryId) continue;
    if (!entry.model) continue;
    for (const message of entry.model) {
      const at = new Date(message.timestamp).toISOString();
      if (entry.kind === 'pi.user' && message.role === 'user') {
        if (classification.inputKindByEntry.get(entry.id) !== 'owner') continue;
        const matched = byEntry?.get(entry.id);
        const raw = matched ? matched.message : typedText(message.content as string | Block[]);
        const text = raw.trim();
        if (text) messages.push({ entry: entry.id, role: 'owner', text, at });
      } else if (entry.kind === 'pi.assistant' && message.role === 'assistant') {
        if (!classification.finalAnswerEntryIds.has(entry.id)) continue;
        const text = (message.content as Block[])
          .flatMap(block => (block.type === 'text' && block.text ? [block.text] : []))
          .join('\n\n')
          .trim();
        if (text) messages.push({ entry: entry.id, role: 'wivyn', text, at });
      }
    }
  }
  return messages;
}

/**
 * Projects a conversation's the database into ordered transcript items: committed entries first, then the in-flight
 * generation and running tools from `pi.live`, marked `live`. `requests` are the admitted requests, oldest first;
 * `tool` finds an installed tool's metadata by name.
 */
export function projectTranscript({
  entries,
  live,
  requests,
  tool: toolNamed,
  imagePathsFor,
  placedSubmissions,
  isChild,
}: {
  entries: readonly EntryRecord[];
  live: LiveState;
  requests: readonly Request[];
  tool: (name: string) => ModuleTool | undefined;
  imagePathsFor?: (requestId: string | null, entryId: EntryId) => string[] | undefined;
  placedSubmissions?: PlacedSubmissions | undefined;
  isChild?: boolean | undefined;
}): { turns: Turn[]; items: TranscriptItem[] } {
  const classification = classifyEntries(entries, { requests, live, placedSubmissions, isChild });
  const requestCount = requests.length;
  const requestOf = new Map<EntryId, number>();
  const turns: Turn[] = new Array(requestCount);
  for (let i = 0; i < requestCount; i++) {
    const r = requests[i]!;
    if (r.entry !== undefined) requestOf.set(r.entry, i);
    const effectiveProvenance = r.provenance ?? r.source;
    turns[i] = {
      requestId: r.requestId,
      message: r.message,
      ...(r.images ? { images: r.images } : {}),
      ...(r.files?.length ? { files: r.files } : {}),
      status: r.status,
      placed: r.entry !== undefined,
      ...(r.source ? { source: r.source } : {}),
      ...(effectiveProvenance ? { provenance: effectiveProvenance } : {}),
    };
  }

  const items: TranscriptItem[] = [];
  const tools = new Map<string, Extract<TranscriptItem, { type: 'tool' }>>();
  let current: string | null = null;
  let currentTurn: Turn | undefined;
  /** A settled turn ends with its error, if it failed. */
  const closeTurn = () => {
    if (!current || !currentTurn || currentTurn.status !== 'failed') return;
    items.push({ seq: items.length, type: 'error', requestId: current, live: false, code: 'provider_failed' });
  };

  const assistant = (
    content: readonly Block[],
    partial: boolean,
    isLive: boolean,
    truncatedByLength = false,
    answerStage?: AnswerStage,
  ) => {
    for (let i = 0; i < content.length; i++) {
      const block = content[i]!;
      const bType = block.type;
      if (bType === 'thinking') {
        if (!block.redacted && block.thinking) {
          items.push({ seq: items.length, type: 'reasoning', requestId: current, live: isLive, text: clip(block.thinking) });
        }
      } else if (bType === 'text') {
        if (block.text) {
          items.push(
            partial
              ? { seq: items.length, type: 'partial', requestId: current, live: isLive, text: clip(block.text) }
              : {
                  seq: items.length,
                  type: 'message',
                  role: 'wivyn',
                  requestId: current,
                  live: isLive,
                  text: clip(block.text),
                  ...(!isLive && answerStage ? { answer: answerStage } : {}),
                },
          );
        }
      } else if (bType === 'toolCall' && block.id && block.name) {
        const tool: Extract<TranscriptItem, { type: 'tool' }> = {
          seq: items.length,
          type: 'tool',
          requestId: current,
          live: isLive,
          callId: block.id,
          name: block.name,
          arguments: clipJson(block.arguments ?? {}),
          status: truncatedByLength ? 'error' : 'pending',
          output: truncatedByLength ? 'Tool call truncated by output token limit and not executed.' : '',
          truncated: false,
          details: truncatedByLength ? { truncated: true, reason: 'length' } : null,
          contentType: truncatedByLength ? 'text' : contentType(toolNamed(block.name), null, ''),
        };
        if (!truncatedByLength) tools.set(block.id, tool);
        items.push(tool);
      }
    }
  };
  const settleTool = (
    tool: Extract<TranscriptItem, { type: 'tool' }>,
    output: string,
    details: JsonValue | null,
    state: ToolItem['status'] | 'sleeping' | 'waiting',
    isLive: boolean,
  ) => {
    tool.output = clip(output);
    tool.truncated = output.length > TRANSCRIPT_LIMITS.text;
    tool.details = details === null ? null : clipJson(details);
    tool.status = state === 'sleeping' || state === 'waiting' ? 'running' : state;
    tool.contentType = contentType(toolNamed(tool.name), details, output);
    tool.live = isLive;
  };

  for (let ei = 0; ei < entries.length; ei++) {
    const entry = entries[ei]!;
    const model = entry.model;
    if (!model) continue;
    const reqIdx = requestOf.get(entry.id);
    if (reqIdx !== undefined) {
      const ts = model[0]?.timestamp;
      if (typeof ts === 'number' && Number.isFinite(ts)) {
        turns[reqIdx]!.createdAt = fastIsoTimestamp(ts);
      }
    }
    const kind = entry.kind;
    for (let mi = 0; mi < model.length; mi++) {
      const message = model[mi]!;
      if (kind === 'pi.user' && message.role === 'user') {
        if (classification.internalFeedbackEntryIds.has(entry.id)) {
          // Suppress Pi-appended onYield continuation from owner transcript while preserving `current` requestId.
          continue;
        }
        closeTurn();
        currentTurn = reqIdx !== undefined ? turns[reqIdx] : undefined;
        current = currentTurn ? currentTurn.requestId : null;
        const content = message.content as string | Block[];
        const text = currentTurn ? currentTurn.message : typedText(content);
        const images = currentTurn?.images ?? imagesIn(content);
        const imagePaths = imagePathsFor?.(current, entry.id);
        const files = currentTurn?.files;
        const source = currentTurn?.source;
        const provenance = currentTurn?.provenance ?? classification.wireProvenanceByEntry.get(entry.id);
        items.push({
          seq: items.length,
          type: 'message',
          role: 'owner',
          requestId: current,
          live: false,
          text: clip(text),
          ...(images ? { images } : {}),
          ...(imagePaths?.length ? { imagePaths } : {}),
          ...(files?.length ? { files } : {}),
          ...(source ? { source } : {}),
          ...(provenance ? { provenance } : {}),
        });
      } else if (kind === TASK_REPORT_ENTRY_KIND && message.role === 'user') {
        const entryData =
          entry.data && typeof entry.data === 'object' && !Array.isArray(entry.data)
            ? (entry.data as Record<string, unknown>)
            : undefined;
        const isPassiveInTurn =
          reqIdx === undefined &&
          (Boolean(placedSubmissions?.writes.has(entry.id)) || entryData?.inTurn === true);
        if (!isPassiveInTurn) {
          closeTurn();
          currentTurn = reqIdx !== undefined ? turns[reqIdx] : undefined;
          current = currentTurn ? currentTurn.requestId : null;
        }
        const content = message.content as string | Block[];
        const text = !isPassiveInTurn && currentTurn ? currentTurn.message : typedText(content);
        const source = taskReportSource(entry.data) ?? (!isPassiveInTurn ? currentTurn?.source : undefined);
        const provenance: InputProvenance | undefined =
          source ?? (!isPassiveInTurn ? currentTurn?.provenance : undefined);
        if (!isPassiveInTurn && source && currentTurn && !currentTurn.source) {
          currentTurn.source = source;
        }
        if (!isPassiveInTurn && provenance && currentTurn && !currentTurn.provenance) {
          currentTurn.provenance = provenance;
        }
        items.push({
          seq: items.length,
          type: 'message',
          role: 'owner',
          requestId: current,
          live: false,
          text: clip(text),
          ...(source ? { source } : {}),
          ...(provenance ? { provenance } : {}),
        });
      } else if (kind === ROUTINE_TRIGGER_ENTRY_KIND && message.role === 'user') {
        closeTurn();
        currentTurn = reqIdx !== undefined ? turns[reqIdx] : undefined;
        current = currentTurn ? currentTurn.requestId : null;
        const content = message.content as string | Block[];
        const text = currentTurn ? currentTurn.message : typedText(content);
        const provenance = routineTriggerProvenance(entry.data) ?? currentTurn?.provenance;
        if (provenance && currentTurn && !currentTurn.provenance) {
          currentTurn.provenance = provenance;
        }
        items.push({
          seq: items.length,
          type: 'message',
          role: 'owner',
          requestId: current,
          live: false,
          text: clip(text),
          ...(provenance ? { provenance } : {}),
        });
      } else if (kind === 'pi.assistant' && message.role === 'assistant') {
        const truncatedByLength = message.stopReason === 'length';
        const answerStage: AnswerStage | undefined = classification.candidateAnswerEntryIds.has(entry.id)
          ? 'candidate'
          : classification.finalAnswerEntryIds.has(entry.id)
            ? 'final'
            : undefined;
        assistant(
          message.content as Block[],
          message.stopReason === 'aborted' || truncatedByLength,
          false,
          truncatedByLength,
          answerStage,
        );
      } else if (kind === 'pi.tool-result' && message.role === 'toolResult') {
        let tool = tools.get(message.toolCallId);
        if (!tool) {
          tool = {
            seq: items.length,
            type: 'tool',
            requestId: current,
            live: false,
            callId: message.toolCallId,
            name: message.toolName,
            arguments: {},
            status: 'pending',
            output: '',
            truncated: false,
            details: null,
            contentType: 'text',
          };
          tools.set(message.toolCallId, tool);
          items.push(tool);
        }
        settleTool(
          tool,
          contentText(message.content as Block[]),
          (message.details ?? null) as JsonValue | null,
          message.isError ? 'error' : 'done',
          false,
        );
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
  return { turns, items };
}

/** The newest `limit` items before the `before` cursor, and the cursor for the page older than that. */
export function transcriptPage(items: readonly TranscriptItem[], page: TranscriptPage = {}) {
  const end = Math.min(page.before ?? items.length, items.length);
  const start = Math.max(0, end - (page.limit ?? TRANSCRIPT_LIMITS.page));
  return { items: items.slice(start, end), page: { before: start > 0 ? start : null } };
}
