import { randomInt } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { feishuConfig, ModuleError, type FeishuStatus } from '@wivyn/protocol';
import type { z } from 'zod';
import { atomicWriteFile } from '../../runtime/atomic-file.js';
import { defineTool, type ModuleContext, type ModuleTool, Type } from '../../runtime/module.js';
import { createSerialQueue } from '../../runtime/serial-queue.js';
import type { ChannelsSendResult } from './index.js';
import { createFeishuClient, type FeishuClient, type FeishuEvent, type FeishuFactory } from './feishu-client.js';
import { attachments, bounded, feishuChunks, feishuId, FILE_LIMIT, messageContent, pruneAttachments } from './feishu-message.js';
import { formatScheduleOverview, normalizeChatIds, PAIRING_TTL_MS } from './schema.js';
import { codesMatch, parseSlashCommand, runConversationTurn, type ChunkProgress } from './telegram.js';

type Patch = z.infer<typeof feishuConfig>;
function settings(input: Patch = {}) {
  return {
    enabled: input.enabled ?? false, domain: input.domain ?? 'feishu',
    appId: input.appId ?? null, appSecret: input.appSecret ?? null,
    ownerOpenIds: normalizeChatIds(input.ownerOpenIds ?? []),
    ownerChatIds: normalizeChatIds(input.ownerChatIds ?? []),
    allowedGroupChatIds: normalizeChatIds(input.allowedGroupChatIds ?? []),
    activeConversationId: input.activeConversationId ?? null,
    proactive: input.proactive ?? false,
  };
}

export const FEISHU_PREFIX = 'feishu:';
const idPattern = /^[a-zA-Z0-9_-]{1,100}$/;
const target = (id: string) => FEISHU_PREFIX + id;

export function feishuChannel(ctx: ModuleContext, opts: {
  factory?: FeishuFactory | undefined;
  persist(): Promise<void>;
  replyTimeoutMs: number;
  initialBackoffMs: number;
  maxBackoffMs: number;
}) {
  let config = settings();
  let stored: unknown;
  let lastError: string | null = null;
  let connected = false;
  let pairing: { code: string; expires: number } | undefined;
  let client: FeishuClient | undefined;
  let controller = new AbortController();
  let retry: NodeJS.Timeout | undefined;
  let backoff = opts.initialBackoffMs;
  const incoming = new Map<string, Promise<void>>();
  const queues = new Map<string, ReturnType<typeof createSerialQueue>>();
  const receipts = new Set<string>();
  const saveReceipts = createSerialQueue();
  const receiptFile = () => join(ctx.directory, 'feishu-receipts.json');
  const downloads = () => join(ctx.directory, 'feishu-files');
  const changed = () => ctx.emit('changed', {});
  const configured = () => Boolean(config.appId && config.appSecret);
  const usable = () => config.enabled && configured();
  const redact = (text: string) => [config.appSecret, config.appId].reduce<string>(
    (out, secret) => secret ? out.replaceAll(secret, '[redacted]') : out, text,
  );

  function status(): FeishuStatus {
    const { appId: _id, appSecret: _secret, ...safe } = config;
    return { ...safe, connected, configured: configured(), lastError };
  }

  async function persist() {
    stored = config;
    await opts.persist();
    changed();
  }

  async function sendText(api: FeishuClient, chat: string, text: string, replyTo?: string, progress?: ChunkProgress) {
    const chunks = feishuChunks(redact(text));
    let count = 0;
    for (let i = progress?.start ?? 0; i < chunks.length; i++) {
      if (api !== client || controller.signal.aborted || (progress && !progress.beforeSend())) throw new Error('delivery_stopped');
      await api.send(chat, 'text', chunks[i]!, replyTo);
      progress?.confirmed(i + 1, i + 1 === chunks.length);
      count++;
    }
    return count;
  }

  async function sendOwner(text: string, address?: string, progress?: ChunkProgress): Promise<ChannelsSendResult> {
    const chatIds: string[] = [];
    const failedChatIds: string[] = [];
    const api = client;
    const targets = config.ownerChatIds.filter(id => !address || target(id) === address);
    if (!api || !usable() || !targets.length) return { sentCount: 0, chatIds, deferred: true };
    let sentCount = 0;
    for (const chat of targets) {
      try {
        sentCount += await sendText(api, chat, text, undefined, progress);
        chatIds.push(target(chat));
      } catch {
        failedChatIds.push(target(chat));
      }
    }
    return { sentCount, chatIds, ...(failedChatIds.length ? { deferred: true, failedChatIds } : {}) };
  }

  async function handle(api: FeishuClient, event: FeishuEvent, bot: string, requestId: string, signal: AbortSignal) {
    const { message, sender } = event;
    const chat = message.chat_id;
    const senderId = sender.sender_id!.open_id!;
    const group = message.chat_type === 'group';
    const reply = (text: string) => sendText(api, chat, text, group ? message.message_id : undefined);
    if (group && (!config.allowedGroupChatIds.includes(chat) || !config.ownerOpenIds.includes(senderId) ||
      !message.mentions?.some(item => item.id.open_id === bot))) return;
    const parsed = messageContent(message, bot);
    if (!parsed) return;
    const slash = parseSlashCommand(parsed.text);
    if (slash?.command === 'pair') {
      if (group) return;
      if (!pairing || ctx.now() >= pairing.expires || !codesMatch(pairing.code, slash.args)) {
        await reply('Invalid or expired pairing code.');
        return;
      }
      pairing = undefined;
      config.ownerOpenIds = normalizeChatIds([senderId, ...config.ownerOpenIds]);
      config.ownerChatIds = normalizeChatIds([chat, ...config.ownerChatIds]);
      await persist();
      await reply('Paired with Wivyn.');
      return;
    }
    if (!group && !config.ownerOpenIds.includes(senderId) && !config.ownerChatIds.includes(chat)) {
      await reply('Start pairing in Wivyn and send /pair <code>.');
      return;
    }
    if (!group && !config.ownerChatIds.includes(chat)) {
      config.ownerChatIds = normalizeChatIds([chat, ...config.ownerChatIds]);
      await persist();
    }
    signal.throwIfAborted();
    if (slash?.command === 'status') {
      await reply('Wivyn Feishu is connected.');
      return;
    }
    if (!group && slash?.command === 'today') {
      await reply(ctx.has('schedule') ? formatScheduleOverview(ctx.use('schedule').overview({ days: 1 })) : 'Schedule unavailable.');
      return;
    }
    if (!group && slash?.command === 'capture') {
      if (!slash.args || !ctx.has('schedule')) { await reply('Usage: /capture <task>'); return; }
      ctx.use('schedule').captureItems([{ kind: 'task', title: redact(slash.args).slice(0, 300), source: 'chat' }]);
      await reply('Captured.');
      return;
    }
    if (!parsed.text && !parsed.resources.length) return;
    if (parsed.resources.some(item => item.kind === 'file')) await pruneAttachments(downloads(), ctx.now());
    const content = await attachments(api, message.message_id, parsed.resources, join(downloads(), requestId), signal, redact);
    signal.throwIfAborted();
    const conversations = ctx.use('conversations');
    const groupId = (id: string) => feishuId(config.appId!, id);
    const active = group ? groupId(chat) : config.activeConversationId ??
      (await conversations.list()).find(row => !row.archived && !config.allowedGroupChatIds.some(id => groupId(id) === row.conversationId))?.conversationId ?? null;
    signal.throwIfAborted();
    if (!group && active && !config.activeConversationId) {
      config.activeConversationId = active;
      await persist();
    }
    const route = target(chat);
    if (ctx.has('proactivity')) ctx.use('proactivity').registerTelegramRequest(requestId, route);
    const text = (group ? '[Feishu ' + senderId + '] ' : '') + redact(parsed.text);
    const answer = await runConversationTurn({
      ctx, requestId, signal, text, ...content, activeConversationId: active,
      replyTimeoutMs: opts.replyTimeoutMs,
      async onConversationCreated(id) {
        if (!group && !signal.aborted) { config.activeConversationId = id; await persist(); }
      },
    });
    if (answer && !signal.aborted && (!ctx.has('proactivity') || ctx.use('proactivity').canReply(requestId, route))) {
      await reply(answer);
    }
  }

  function receive(api: FeishuClient, event: FeishuEvent, bot: string) {
    const signal = controller.signal;
    const { sender, message } = event;
    const open = sender?.sender_id?.open_id;
    if (signal.aborted || api !== client || !usable() || (event.app_id && event.app_id !== config.appId) ||
        sender?.sender_type !== 'user' || sender.is_agent || !open || open === bot || !idPattern.test(open) ||
        !message || !['group', 'p2p'].includes(message.chat_type) || !idPattern.test(message.chat_id) ||
        !message.message_id || !idPattern.test(message.message_id)) return Promise.resolve();
    const chat = message.chat_id;
    const id = feishuId(config.appId!, chat, message.message_id);
    if (receipts.has(id)) return Promise.resolve();
    const prior = incoming.get(id);
    if (prior) return prior;
    const queue = queues.get(chat) ?? createSerialQueue();
    queues.set(chat, queue);
    const work = queue(async () => {
      if (signal.aborted || api !== client) return;
      try {
        await handle(api, event, bot, id, signal);
        receipts.add(id);
        if (receipts.size > 2048) receipts.delete(receipts.values().next().value!);
        await saveReceipts(() => atomicWriteFile(receiptFile(), JSON.stringify([...receipts]), { mode: 0o600 }));
      } catch {
        if (!signal.aborted) {
          lastError = 'feishu_message_failed';
          changed();
          const group = message.chat_type === 'group';
          await sendText(api, chat, 'Unable to process this message or attachment.', group ? message.message_id : undefined).catch(() => {});
        }
      }
    });
    incoming.set(id, work);
    return work.finally(() => {
      incoming.delete(id);
      if (queues.get(chat) === queue && !incoming.size) queues.clear();
    });
  }

  function connect() {
    if (!usable() || controller.signal.aborted) return;
    const signal = controller.signal;
    const state = (status: 'open' | 'reconnecting' | 'failed') => {
      if (signal.aborted || retry) return;
      connected = status === 'open';
      lastError = connected ? null : 'feishu_' + status;
      if (connected) backoff = opts.initialBackoffMs;
      if (status === 'failed') {
        const old = client;
        client = undefined;
        old?.close();
        retry = setTimeout(() => { retry = undefined; connect(); }, backoff);
        retry.unref();
        backoff = Math.min(opts.maxBackoffMs, backoff * 2);
      }
      changed();
    };
    void (opts.factory ?? createFeishuClient)({ appId: config.appId!, appSecret: config.appSecret!, domain: config.domain })
      .then(async api => {
        if (signal.aborted) { api.close(); return; }
        client = api;
        await api.start((event, bot) => receive(api, event, bot), next => {
          if (api === client) state(next);
        }).catch(() => { if (api === client) state('failed'); });
      }).catch(() => state('failed'));
  }

  function disconnect() {
    controller.abort();
    clearTimeout(retry);
    retry = undefined;
    client?.close();
    client = undefined;
    connected = false;
    pairing = undefined;
  }

  const tool: ModuleTool = {
    ...defineTool({
      name: 'feishu_send', replay: 'unsafe',
      description: 'Send requested text, an image or a file to paired Feishu owner chats. Use absolute or workspace-relative paths.',
      parameters: Type.Object({
        text: Type.Optional(Type.String({ minLength: 1, maxLength: 16000 })),
        image: Type.Optional(Type.String({ minLength: 1 })),
        file: Type.Optional(Type.String({ minLength: 1 })),
      }),
      async execute(input, call, context) {
        const error = (text: string) => ({ isError: true, output: [{ type: 'text' as const, text }] });
        const api = client;
        if (!api || !usable() || !config.ownerChatIds.length) return error('feishu_not_paired');
        const origin = await ctx.use('conversations').provenanceOf(call.conversationId, call.taskId);
        if (origin?.provenance !== 'owner' || !origin.rootRequestId || origin.childConversationId) return error('owner_provenance_required');
        if (!input.text?.trim() && !input.image && !input.file) return error('message_required');
        try {
          const signal = AbortSignal.any([controller.signal, context.abortSignal ?? controller.signal]);
          let count = 0;
          for (const chat of config.ownerChatIds) {
            signal.throwIfAborted();
            if (input.text) count += await sendText(api, chat, input.text);
            for (const kind of ['image', 'file'] as const) {
              const path = input[kind];
              if (!path) continue;
              const file = resolve(call.env?.cwd ?? ctx.home, path);
              const info = await stat(file);
              if (!info.isFile() || info.size > FILE_LIMIT) throw new Error('invalid_attachment');
              const data = await bounded(createReadStream(file), FILE_LIMIT, signal);
              if (config.appSecret && data.includes(config.appSecret)) throw new Error('sensitive_attachment');
              const key = await api.upload(kind, redact(basename(file)), data);
              signal.throwIfAborted();
              await api.send(chat, kind, key);
              count++;
            }
          }
          return { output: [{ type: 'text' as const, text: JSON.stringify({ sentCount: count }) }] };
        } catch { return error('feishu_send_failed'); }
      },
    }),
    deferred: true, effect: 'none',
  };

  return {
    tool, status, sendOwner, connect, disconnect,
    stored: () => stored,
    targets: (reply = false) => usable() && (reply || config.proactive)
      ? [...config.ownerChatIds, ...(reply ? config.allowedGroupChatIds : [])].map(target) : [],
    async load(path: string) {
      try {
        const raw = JSON.parse(await readFile(path, 'utf8'));
        stored = raw?.feishu;
        if (stored !== undefined) config = settings(feishuConfig.parse(stored));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') lastError = 'invalid_feishu_config';
      }
      const saved = await readFile(receiptFile(), 'utf8').catch(() => '[]');
      try { for (const id of JSON.parse(saved)) if (typeof id === 'string') receipts.add(id); } catch { /* Request IDs remain deterministic. */ }
      await pruneAttachments(downloads(), ctx.now());
    },
    async configure(patch: Patch) {
      disconnect();
      const reset = (patch.appId !== undefined && patch.appId !== config.appId) || (patch.domain && patch.domain !== config.domain);
      config = settings({ ...(reset ? {} : config), ...patch });
      controller = new AbortController();
      lastError = null;
      await persist();
      connect();
      return status();
    },
    pair() {
      if (!usable()) throw new ModuleError('feishu_not_configured');
      pairing = { code: randomInt(0, 1_000_000).toString().padStart(6, '0'), expires: ctx.now() + PAIRING_TTL_MS };
      return { code: pairing.code, expiresAt: new Date(pairing.expires).toISOString() };
    },
  };
}
