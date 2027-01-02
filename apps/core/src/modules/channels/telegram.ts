import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { errorCode, type MessageImage } from '@wivyn/protocol';
import { BACKGROUND_CONTEXT, type ModuleContext } from '../../runtime/module.js';
import { DEFAULT_TELEGRAM_API_BASE_URL, TELEGRAM_MAX_CHUNK_CHARS } from './schema.js';

export type TelegramUser = {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
};

export type TelegramChat = {
  id: number | string;
  type?: string;
  title?: string;
  username?: string;
  first_name?: string;
  last_name?: string;
};

export type TelegramMessage = {
  message_id: number;
  date?: number;
  chat: TelegramChat;
  from?: TelegramUser;
  text?: string;
};

export type TelegramUpdate = {
  update_id: number;
  message?: TelegramMessage;
  edited_message?: TelegramMessage;
};

type TelegramEnvelope<T> = { ok: true; result: T } | { ok: false; error_code?: number; description?: string };

export class TelegramApiError extends Error {
  readonly statusCode: number | undefined;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = 'TelegramApiError';
    this.statusCode = statusCode;
  }
}

/** Strips any bot token occurrences so secrets never leak into logs, status, or protocol errors. */
export function redactTelegramToken(text: string, token?: string | null): string {
  let clean = text.replace(/\/bot[^/\s]+/g, '/bot[REDACTED]');
  if (token && token.length > 0) {
    clean = clean.split(token).join('[REDACTED]');
  }
  return clean;
}

/**
 * Splits `text` into Telegram-safe chunks (`<= maxLen`, default 3900) preferring paragraph, line,
 * then word boundaries without losing content or splitting UTF-16 surrogate pairs.
 */
export function chunkTelegramText(text: string, maxLen = TELEGRAM_MAX_CHUNK_CHARS): string[] {
  const limit = Math.max(1, Math.floor(maxLen));
  if (text.length === 0) return [];
  if (text.length <= limit) return [text];

  const chunks: string[] = [];
  let remaining = text;
  const minSoftBreak = Math.floor(limit * 0.3);

  while (remaining.length > limit) {
    const windowText = remaining.slice(0, limit);
    let splitAt = -1;
    let skipChars = 0;

    const paraIdx = windowText.lastIndexOf('\n\n');
    if (paraIdx >= minSoftBreak) {
      splitAt = paraIdx;
      skipChars = 2;
    } else {
      const lineIdx = windowText.lastIndexOf('\n');
      if (lineIdx >= minSoftBreak) {
        splitAt = lineIdx;
        skipChars = 1;
      } else {
        const spaceIdx = windowText.lastIndexOf(' ');
        if (spaceIdx >= minSoftBreak) {
          splitAt = spaceIdx;
          skipChars = 1;
        } else {
          splitAt = limit;
          // Avoid splitting a UTF-16 high surrogate from its low surrogate.
          const lastCode = remaining.charCodeAt(splitAt - 1);
          if (splitAt > 1 && lastCode >= 0xd800 && lastCode <= 0xdbff) {
            splitAt -= 1;
          }
          skipChars = 0;
        }
      }
    }

    const piece = remaining.slice(0, splitAt);
    if (piece.length > 0) {
      chunks.push(piece);
    }
    remaining = remaining.slice(splitAt + skipChars);
  }

  if (remaining.length > 0) {
    chunks.push(remaining);
  }
  return chunks;
}

export type TelegramClientOptions = {
  botToken: string;
  apiBaseUrl?: string | null;
  requestTimeoutMs?: number;
};

export type TelegramClient = {
  getMe(signal?: AbortSignal): Promise<TelegramUser>;
  getUpdates(
    params?: {
      offset?: number;
      timeout?: number;
      limit?: number;
      allowedUpdates?: string[];
    },
    signal?: AbortSignal,
  ): Promise<TelegramUpdate[]>;
  sendMessage(
    params: {
      chatId: string;
      text: string;
      parseMode?: 'Markdown' | 'HTML';
    },
    signal?: AbortSignal,
  ): Promise<TelegramMessage>;
  sendChatAction(
    params: {
      chatId: string;
      action: 'typing';
    },
    signal?: AbortSignal,
  ): Promise<boolean>;
};

const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

function combineSignals(parent: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return parent ? AbortSignal.any([parent, timeoutSignal]) : timeoutSignal;
}

export function createTelegramClient(options: TelegramClientOptions): TelegramClient {
  const baseUrl = (options.apiBaseUrl ?? DEFAULT_TELEGRAM_API_BASE_URL).replace(/\/+$/, '');
  const token = options.botToken;
  const defaultTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

  async function callApi<T>(
    method: string,
    payload: Record<string, unknown>,
    signal: AbortSignal | undefined,
    timeoutMs: number,
  ): Promise<T> {
    const url = `${baseUrl}/bot${token}/${method}`;
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(payload),
        signal: combineSignals(signal, timeoutMs),
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      const msg = error instanceof Error ? error.message : String(error);
      throw new TelegramApiError(redactTelegramToken(msg, token));
    }

    let body: TelegramEnvelope<T>;
    try {
      body = (await response.json()) as TelegramEnvelope<T>;
    } catch {
      throw new TelegramApiError(`Telegram HTTP ${response.status}`, response.status);
    }

    if (!response.ok || !body || typeof body !== 'object' || !body.ok) {
      const description =
        body && typeof body === 'object' && 'description' in body && typeof body.description === 'string'
          ? body.description
          : `Telegram HTTP ${response.status}`;
      const code =
        body && typeof body === 'object' && 'error_code' in body && typeof body.error_code === 'number'
          ? body.error_code
          : response.status;
      throw new TelegramApiError(redactTelegramToken(description, token), code);
    }

    return body.result;
  }

  return {
    getMe(signal) {
      return callApi<TelegramUser>('getMe', {}, signal, defaultTimeoutMs);
    },

    getUpdates(params = {}, signal) {
      const body: Record<string, unknown> = {};
      if (params.offset !== undefined) body.offset = params.offset;
      if (params.timeout !== undefined) body.timeout = params.timeout;
      if (params.limit !== undefined) body.limit = params.limit;
      if (params.allowedUpdates !== undefined) body.allowed_updates = params.allowedUpdates;
      const pollTimeoutMs = Math.max(defaultTimeoutMs, ((params.timeout ?? 0) + 15) * 1_000);
      return callApi<TelegramUpdate[]>('getUpdates', body, signal, pollTimeoutMs);
    },

    sendMessage(params, signal) {
      const body: Record<string, unknown> = {
        chat_id: params.chatId,
        text: params.text,
      };
      if (params.parseMode) body.parse_mode = params.parseMode;
      return callApi<TelegramMessage>('sendMessage', body, signal, defaultTimeoutMs);
    },

    sendChatAction(params, signal) {
      return callApi<boolean>(
        'sendChatAction',
        { chat_id: params.chatId, action: params.action },
        signal,
        defaultTimeoutMs,
      );
    },
  };
}

export function codesMatch(expected: string, supplied: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(supplied, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function formatSenderName(message: TelegramMessage, chatId: string): string {
  const from = message.from;
  if (from) {
    const full = [from.first_name, from.last_name].filter(Boolean).join(' ').trim();
    if (full) return full.slice(0, 200);
    if (from.username) return `@${from.username}`.slice(0, 200);
  }
  return `chat:${chatId}`.slice(0, 200);
}

export function parseSlashCommand(text: string): { command: string; args: string } | null {
  const match = /^\/([a-zA-Z0-9_]+)(?:@[a-zA-Z0-9_]+)?(?:\s+([\s\S]*))?$/.exec(text.trim());
  return match ? { command: match[1]!.toLowerCase(), args: (match[2] ?? '').trim() } : null;
}

export function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref();
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export type ChunkProgress = {
  start: number;
  beforeSend(): boolean;
  confirmed(next: number, complete: boolean): void;
};

export async function sendChunkedText(
  client: TelegramClient,
  chatId: string,
  text: string,
  signal?: AbortSignal,
  progress?: ChunkProgress,
): Promise<number> {
  let count = 0;
  const chunks = chunkTelegramText(text, TELEGRAM_MAX_CHUNK_CHARS);
  for (let i = progress?.start ?? 0; i < chunks.length; i++) {
    signal?.throwIfAborted();
    if (progress && !progress.beforeSend()) throw new Error('delivery_deferred');
    await client.sendMessage({ chatId, text: chunks[i]! }, signal);
    count += 1;
    progress?.confirmed(i + 1, i + 1 === chunks.length);
  }
  return count;
}

export async function raceTimeoutOrAbort<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<{ kind: 'ok'; value: T } | { kind: 'timeout' } | { kind: 'aborted' }> {
  if (signal.aborted) return { kind: 'aborted' };
  return new Promise((resolve, reject) => {
    const finish = (cb: () => void) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      cb();
    };
    const onAbort = () => finish(() => resolve({ kind: 'aborted' }));
    const timer = setTimeout(() => finish(() => resolve({ kind: 'timeout' })), timeoutMs);
    timer.unref();
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => finish(() => resolve({ kind: 'ok', value })),
      err => finish(() => reject(err)),
    );
  });
}

/** Derives a stable RFC 4122 UUID for a Telegram message so redeliveries remain idempotent by requestId. */
export function telegramMessageRequestId(chatId: string, messageId: number): string {
  const hash = createHash('sha256').update(`wivyn:telegram:${chatId}:${messageId}`).digest();
  hash[6] = (hash[6]! & 0x0f) | 0x50;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

const REPLY_TIMEOUT_TEXT = 'Still working on that — check the Wivyn desktop app for the full response.';
const REPLY_FAILED_TEXT = 'Sorry, I could not complete that request. Check Wivyn on desktop for details.';

export async function runConversationTurn(params: {
  ctx: ModuleContext;
  text: string;
  images?: MessageImage[];
  files?: string[];
  activeConversationId: string | null;
  onConversationCreated: (id: string) => Promise<void>;
  replyTimeoutMs: number;
  replyPollIntervalMs?: number;
  signal: AbortSignal;
  requestId?: string | undefined;
}): Promise<string> {
  const { ctx, text, activeConversationId, onConversationCreated, replyTimeoutMs, signal } = params;
  if (!ctx.has('conversations')) return 'Wivyn conversations runtime is currently unavailable.';
  if (ctx.has('models') && ctx.use('models').readiness() !== 'ready') {
    return 'Wivyn model is not configured yet. Configure a model in Wivyn Settings first.';
  }
  const conv = ctx.use('conversations');
  const requestId = params.requestId ?? randomUUID();

  let conversationId = activeConversationId;
  if (!conversationId) {
    conversationId = randomUUID();
    await conv.create({ conversationId });
    await onConversationCreated(conversationId);
  } else {
    const owned = await conv.list();
    if (!owned.some(item => item.conversationId === conversationId)) {
      const existingWorkspace = (await conv.workspaces()).find(
        item => item.conversationId === conversationId,
      );
      if (existingWorkspace) {
        conversationId = randomUUID();
        await conv.create({ conversationId });
        await onConversationCreated(conversationId);
      } else {
        try {
          await conv.create({ conversationId });
        } catch (error) {
          if (errorCode(error) !== 'conversation_identity_conflict') throw error;
          conversationId = randomUUID();
          await conv.create({ conversationId });
          await onConversationCreated(conversationId);
        }
      }
    }
  }

  if (signal.aborted) return '';
  await conv.submit({
    schemaVersion: 1, requestId, conversationId, message: text,
    ...(params.images ? { images: params.images } : {}), ...(params.files ? { files: params.files } : {}),
  });
  const submission = await conv.submission(conversationId, requestId);
  if (!submission) return REPLY_FAILED_TEXT;

  const settled = await raceTimeoutOrAbort(submission.wait(BACKGROUND_CONTEXT), replyTimeoutMs, signal);
  if (settled.kind === 'aborted') return '';
  if (settled.kind === 'timeout') return REPLY_TIMEOUT_TEXT;
  if (settled.value.status !== 'done') {
    return settled.value.type === 'input' && settled.value.reason === 'aborted'
      ? 'That request was cancelled.'
      : REPLY_FAILED_TEXT;
  }

  const result = await conv.requestResult(conversationId, requestId);
  if (result.status !== 'answered') {
    if (result.truncation) {
      const note =
        result.truncation === 'tool_call'
          ? '[Response stopped at token limit before finishing a tool call.]'
          : '[Response truncated at token limit.]';
      return result.reply ? `${result.reply}\n\n${note}` : note;
    }
    return result.status === 'cancelled' ? 'That request was cancelled.' : REPLY_FAILED_TEXT;
  }
  return result.reply || 'Done.';
}
