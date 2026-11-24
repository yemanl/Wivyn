import type { EntryRecord, EntryId, LiveState, SubmissionRecord } from '@earendil-works/pi-durable';
import type { JsonValue } from '@earendil-works/chord';
import {
  TRANSCRIPT_LIMITS,
  type ToolContentType,
  type TranscriptItem,
  type TranscriptPage,
  type Turn,
} from '@wivyn/protocol';
import type { ModuleTool } from '../../runtime/module.js';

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
};

/** Settled turn state of an admitted request. An aborted settlement is a cancellation, not a provider failure. */
export function turnStatus(record: SubmissionRecord | undefined): Turn['status'] {
  if (record?.type === 'input' && record.status === 'done') return 'answered';
  if (record?.type === 'input' && record.status === 'unanswered')
    return record.reason === 'aborted' ? 'cancelled' : 'failed';
  return 'pending';
}

const clip = (text: string) => text.slice(0, TRANSCRIPT_LIMITS.text);

/** Bound every string inside a JSON value so one huge argument (a written file) cannot blow up a page. */
function clipJson(value: unknown): JsonValue {
  if (typeof value === 'string') return clip(value);
  if (Array.isArray(value)) return value.map(clipJson);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, clipJson(inner)]));
  return typeof value === 'number' || typeof value === 'boolean' ? value : null;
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
  try {
    const parsed: unknown = JSON.parse(output);
    if (parsed && typeof parsed === 'object') return 'json';
  } catch {
    /* plain text */
  }
  return 'text';
}

const contentText = (content: string | readonly Block[]) =>
  typeof content === 'string'
    ? content
    : content.map(block => (block.type === 'text' ? (block.text ?? '') : '[image]')).join('\n');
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

/** The owner's and Wivyn's text in `entries`, oldest first; tool calls, their output and reasoning are left out. */
export function messagesOf(
  entries: readonly EntryRecord[],
  requests?: readonly Request[],
): ConversationMessage[] {
  const byEntry = requests
    ? new Map(
        requests.flatMap(request => (request.entry === undefined ? [] : [[request.entry, request] as const])),
      )
    : undefined;
  const messages: ConversationMessage[] = [];
  for (const entry of entries) {
    for (const message of entry.model ?? []) {
      const at = new Date(message.timestamp).toISOString();
      if (entry.kind === 'pi.user' && message.role === 'user') {
        const raw = byEntry?.has(entry.id)
          ? byEntry.get(entry.id)!.message
          : typedText(message.content as string | Block[]);
        const text = raw.trim();
        if (text) messages.push({ entry: entry.id, role: 'owner', text, at });
      } else if (entry.kind === 'pi.assistant' && message.role === 'assistant') {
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
}: {
  entries: readonly EntryRecord[];
  live: LiveState;
  requests: readonly Request[];
  tool: (name: string) => ModuleTool | undefined;
  imagePathsFor?: (requestId: string | null, entryId: EntryId) => string[] | undefined;
}): { turns: Turn[]; items: TranscriptItem[] } {
  const entryTimestamp = new Map<EntryId, string>();
  for (const entry of entries) {
    const ts = entry.model?.[0]?.timestamp;
    if (typeof ts === 'number' && Number.isFinite(ts)) {
      entryTimestamp.set(entry.id, new Date(ts).toISOString());
    }
  }
  const turns: Turn[] = requests.map(({ requestId, message, images, files, status, entry }) => {
    const createdAt = entry !== undefined ? entryTimestamp.get(entry) : undefined;
    return {
      requestId,
      message,
      ...(images ? { images } : {}),
      ...(files?.length ? { files } : {}),
      ...(createdAt ? { createdAt } : {}),
      status,
    };
  });
  const status = new Map(turns.map(turn => [turn.requestId, turn.status]));
  const requestOf = new Map(
    requests.flatMap(request =>
      request.entry === undefined ? [] : [[request.entry, request.requestId] as const],
    ),
  );

  const items: Item[] = [];
  const tools = new Map<string, ToolItem>();
  let current: string | null = null;
  /** A settled turn ends with its error, if it failed. */
  const closeTurn = () => {
    if (!current || status.get(current) === 'pending') return;
    if (status.get(current) === 'failed')
      items.push({ type: 'error', requestId: current, live: false, code: 'provider_failed' });
  };

  const assistant = (content: readonly Block[], aborted: boolean, isLive: boolean) => {
    for (const block of content) {
      if (block.type === 'thinking' && !block.redacted && block.thinking)
        items.push({ type: 'reasoning', requestId: current, live: isLive, text: clip(block.thinking) });
      else if (block.type === 'text' && block.text)
        items.push(
          aborted
            ? { type: 'partial', requestId: current, live: isLive, text: clip(block.text) }
            : { type: 'message', role: 'wivyn', requestId: current, live: isLive, text: clip(block.text) },
        );
      else if (block.type === 'toolCall' && block.id && block.name) {
        const tool: ToolItem = {
          type: 'tool',
          requestId: current,
          live: isLive,
          callId: block.id,
          name: block.name,
          arguments: clipJson(block.arguments ?? {}),
          status: 'pending',
          output: '',
          truncated: false,
          details: null,
          contentType: contentType(toolNamed(block.name), null, ''),
        };
        tools.set(block.id, tool);
        items.push(tool);
      }
    }
  };
  const settleTool = (
    tool: ToolItem,
    output: string,
    details: JsonValue | null,
    state: ToolItem['status'],
    isLive: boolean,
  ) => {
    tool.output = clip(output);
    tool.truncated = output.length > TRANSCRIPT_LIMITS.text;
    tool.details = details === null ? null : clipJson(details);
    tool.status = state;
    tool.contentType = contentType(toolNamed(tool.name), details, output);
    tool.live = isLive;
  };

  for (const entry of entries) {
    for (const message of entry.model ?? []) {
      if (entry.kind === 'pi.user' && message.role === 'user') {
        closeTurn();
        current = requestOf.get(entry.id) ?? null;
        const turn = turns.find(item => item.requestId === current);
        const content = message.content as string | Block[];
        const text = turn ? turn.message : typedText(content);
        const images = turn?.images ?? imagesIn(content);
        const imagePaths = imagePathsFor?.(current, entry.id);
        const files = turn?.files;
        items.push({
          type: 'message',
          role: 'owner',
          requestId: current,
          live: false,
          text: clip(text),
          ...(images ? { images } : {}),
          ...(imagePaths?.length ? { imagePaths } : {}),
          ...(files?.length ? { files } : {}),
        });
      } else if (entry.kind === 'pi.assistant' && message.role === 'assistant') {
        assistant(message.content as Block[], message.stopReason === 'aborted', false);
      } else if (entry.kind === 'pi.tool-result' && message.role === 'toolResult') {
        let tool = tools.get(message.toolCallId);
        if (!tool) {
          tool = {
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
  return { turns, items: items.map((item, seq) => ({ ...item, seq }) as TranscriptItem) };
}

/** The newest `limit` items before the `before` cursor, and the cursor for the page older than that. */
export function transcriptPage(items: readonly TranscriptItem[], page: TranscriptPage = {}) {
  const end = Math.min(page.before ?? items.length, items.length);
  const start = Math.max(0, end - (page.limit ?? TRANSCRIPT_LIMITS.page));
  return { items: items.slice(start, end), page: { before: start > 0 ? start : null } };
}
