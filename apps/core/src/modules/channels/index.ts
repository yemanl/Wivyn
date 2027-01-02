import { randomInt } from 'node:crypto';
import { join } from 'node:path';
import { FEISHU_PREFIX, feishuChannel } from './feishu.js';
import type { FeishuFactory } from './feishu-client.js';
import { channels as channelsContract, ModuleError, serve } from '@wivyn/protocol';
import {
  defineModule,
  type ModuleContext,
  section,
} from '../../runtime/module.js';
import { createSerialQueue } from '../../runtime/serial-queue.js';
import { createTelegramSendTool, handleOwnerSlash, renderChannelsSection } from './commands.js';
import {
  applyConfigurePatch,
  ChannelIncomingEventSchema,
  defaultTelegramConfig,
  loadChannelsConfig,
  normalizeApiBaseUrl,
  normalizeChatIds,
  PAIRING_TTL_MS,
  PairingSessionSchema,
  type StoredTelegramConfig,
  saveChannelsConfig,
  type TelegramStatus,
  TelegramStatusSchema,
} from './schema.js';
import {
  codesMatch,
  createTelegramClient,
  formatSenderName,
  parseSlashCommand,
  redactTelegramToken,
  runConversationTurn,
  sendChunkedText,
  sleepAbortable,
  telegramMessageRequestId,
  type ChunkProgress,
  TelegramApiError,
  type TelegramClient,
  type TelegramMessage,
} from './telegram.js';

export type ChannelsSendResult = {
  sentCount: number;
  chatIds: string[];
  deferred?: boolean;
  failedChatIds?: string[];
  errors?: Record<string, string>;
};

export type ChannelsApi = {
  status(): TelegramStatus;
  deliveryTargets?(reply?: boolean): string[];
  sendToOwner(text: string, options?: { chatId?: string | null; progress?: ChunkProgress }): Promise<ChannelsSendResult>;
};

declare module '../../runtime/module.js' {
  interface ModuleApis {
    channels: ChannelsApi;
  }
}

export type ChannelsModuleOptions = {
  feishuFactory?: FeishuFactory;
  pollTimeoutSeconds?: number;
  initialBackoffMs?: number;
  maxBackoffMs?: number;
  replyTimeoutMs?: number;
  replyPollIntervalMs?: number;
  requestTimeoutMs?: number;
};

export function channelsModule(options: ChannelsModuleOptions = {}) {
  const pollTimeoutSeconds = options.pollTimeoutSeconds ?? 25;
  const initialBackoffMs = options.initialBackoffMs ?? 1_000;
  const maxBackoffMs = options.maxBackoffMs ?? 30_000;
  const replyTimeoutMs = options.replyTimeoutMs ?? 120_000;
  const replyPollIntervalMs = options.replyPollIntervalMs ?? 150;

  return defineModule((ctx: ModuleContext) => {
    const configPath = join(ctx.home, 'channels.json');
    const persistQueue = createSerialQueue();
    const configQueue = createSerialQueue();

    let config: StoredTelegramConfig = defaultTelegramConfig();
    let connected = false;
    let lastPollAt: string | null = null;
    let lastError: string | null = null;
    let pendingPairingCode: string | null = null;
    let pairingExpiresAtMs: number | null = null;
    let stopped = false;

    let shutdownController = new AbortController();
    let pollController: AbortController | null = null;
    let pollPromise: Promise<void> | null = null;
    let pollGeneration = 0;

    const emitChanged = () => ctx.emit('changed', {});

    const expirePairingIfNeeded = () => {
      if (pairingExpiresAtMs !== null && ctx.now() >= pairingExpiresAtMs) {
        pendingPairingCode = null;
        pairingExpiresAtMs = null;
      }
    };

    const currentStatus = (): TelegramStatus => {
      expirePairingIfNeeded();
      return TelegramStatusSchema.parse({
        enabled: config.enabled,
        connected,
        tokenConfigured: Boolean(config.botToken),
        botUsername: config.botUsername,
        apiBaseUrl: config.apiBaseUrl,
        allowedChatIds: [...config.allowedChatIds],
        activeConversationId: config.activeConversationId,
        lastPollAt,
        lastError,
        pendingPairingCode,
        pairingExpiresAt: pairingExpiresAtMs !== null ? new Date(pairingExpiresAtMs).toISOString() : null,
      });
    };

    const persistConfig = (): Promise<void> => persistQueue(() => saveChannelsConfig(configPath, config, feishu.stored()));
    const feishu = feishuChannel(ctx, {
      factory: options.feishuFactory, persist: persistConfig, replyTimeoutMs, initialBackoffMs, maxBackoffMs,
    });

    const makeClient = (botToken: string, apiBaseUrl: string | null): TelegramClient =>
      createTelegramClient({
        botToken,
        apiBaseUrl,
        ...(options.requestTimeoutMs !== undefined ? { requestTimeoutMs: options.requestTimeoutMs } : {}),
      });

    async function sendToChats(
      text: string,
      targets: readonly string[],
      progress?: ChunkProgress,
    ): Promise<ChannelsSendResult> {
      if (!config.botToken || targets.length === 0) return { sentCount: 0, chatIds: [], deferred: true };
      const client = makeClient(config.botToken, config.apiBaseUrl);
      const chatIds: string[] = [];
      const failedChatIds: string[] = [];
      const errors: Record<string, string> = {};
      let sentCount = 0;
      let deferred = false;
      for (const chatId of targets) {
        try {
          const count = await sendChunkedText(client, chatId, text, shutdownController.signal, {
            start: progress?.start ?? 0,
            beforeSend: () => config.enabled && config.allowedChatIds.includes(chatId) && (progress?.beforeSend() ?? true),
            confirmed(next, complete) {
              sentCount++;
              progress?.confirmed(next, complete);
            },
          });
          if (count > 0) {
            chatIds.push(chatId);

          } else {
            failedChatIds.push(chatId);
          }
        } catch (error) {
          failedChatIds.push(chatId);
          const code = error instanceof TelegramApiError ? error.statusCode : undefined;
          if (shutdownController.signal.aborted || !code || code < 400 || code >= 500 || [408, 425, 429].includes(code)) deferred = true;
          const rawMsg = error instanceof Error ? error.message : String(error);
          errors[chatId] = redactTelegramToken(rawMsg, config.botToken).slice(0, 500);
        }
      }
      return {
        sentCount,
        chatIds,
        ...(deferred ? { deferred } : {}),
        ...(failedChatIds.length > 0 ? { failedChatIds } : {}),
        ...(Object.keys(errors).length > 0 ? { errors } : {}),
      };
    }

    const askConversation = (text: string, signal: AbortSignal, requestId: string) =>
      runConversationTurn({
        ctx,
        text,
        activeConversationId: config.activeConversationId,
        onConversationCreated: async id => {
          config.activeConversationId = id;
          await persistConfig();
          emitChanged();
        },
        replyTimeoutMs,
        replyPollIntervalMs,
        signal,
        requestId,
      });

    async function handleIncomingMessage(
      client: TelegramClient,
      message: TelegramMessage,
      signal: AbortSignal,
    ): Promise<void> {
      if (message.from?.is_bot || typeof message.text !== 'string' || !message.text.trim()) return;
      const chatId = String(message.chat.id);
      const isAllowed = config.allowedChatIds.includes(chatId);
      const slash = parseSlashCommand(message.text);

      if (slash?.command === 'pair') {
        expirePairingIfNeeded();
        const supplied = slash.args.split(/\s+/)[0] ?? '';
        if (pendingPairingCode && supplied && codesMatch(pendingPairingCode, supplied)) {
          if (!isAllowed) config.allowedChatIds = normalizeChatIds([...config.allowedChatIds, chatId]);
          pendingPairingCode = null;
          pairingExpiresAtMs = null;
          await persistConfig();
          emitChanged();
          const ack = isAllowed
            ? 'This chat is already paired with Wivyn.'
            : 'Paired! This chat is now connected to Wivyn.';
          await sendChunkedText(client, chatId, ack, signal);
          return;
        }
        await sendChunkedText(
          client,
          chatId,
          'Invalid or expired pairing code. Start a new pairing session in Wivyn Settings.',
          signal,
        );
        return;
      }

      if (!isAllowed) {
        await sendChunkedText(
          client,
          chatId,
          'This chat is not paired with Wivyn. Start pairing in Wivyn Settings and send /pair <code>.',
          signal,
        );
        return;
      }

      if (
        slash &&
        (await handleOwnerSlash({ ctx, client, chatId, command: slash.command, args: slash.args, signal, currentStatus }))
      ) {
        return;
      }

      const text = message.text.trim();
      ctx.emit(
        'incoming',
        ChannelIncomingEventSchema.parse({
          channel: 'telegram',
          chatId,
          senderName: formatSenderName(message, chatId),
          preview: text.slice(0, 200),
          at: new Date(ctx.now()).toISOString(),
        }),
      );
      await client.sendChatAction({ chatId, action: 'typing' }, signal).catch(() => {});
      const requestId = telegramMessageRequestId(chatId, message.message_id);
      if (ctx.has('proactivity')) ctx.use('proactivity').registerTelegramRequest(requestId, chatId);
      const reply = await askConversation(text, signal, requestId);
      const beforeSend = () => config.enabled && config.allowedChatIds.includes(chatId) &&
        (!ctx.has('proactivity') || ctx.use('proactivity').canReply(requestId, chatId));
      if (reply && !signal.aborted && beforeSend()) {
        await sendChunkedText(client, chatId, reply, signal, {start: 0, beforeSend, confirmed() {}});
      }
    }

    async function stopPolling(): Promise<void> {
      pollGeneration += 1;
      pollController?.abort();
      pollController = null;
      const active = pollPromise;
      pollPromise = null;
      if (active) await active.catch(() => {});
      connected = false;
    }

    function startPolling(): void {
      if (stopped || !config.enabled || !config.botToken) return;
      const generation = ++pollGeneration;
      const controller = new AbortController();
      pollController = controller;
      const botToken = config.botToken;
      const client = makeClient(botToken, config.apiBaseUrl);

      const loop = (async () => {
        let backoffMs = initialBackoffMs;
        // Always perform a fast getMe() check on start/reconnect so status flips to `connected`
        // immediately rather than stalling in "connecting..." for the full 25s getUpdates long poll.
        let verified = false;
        while (!stopped && generation === pollGeneration && !controller.signal.aborted) {
          try {
            if (!verified) {
              const me = await client.getMe(controller.signal);
              if (generation !== pollGeneration || controller.signal.aborted) break;
              const nextUsername = me.username ?? null;
              if (config.botUsername !== nextUsername) {
                config.botUsername = nextUsername;
                await persistConfig();
              }
              verified = true;
              connected = true;
              lastPollAt = new Date(ctx.now()).toISOString();
              lastError = null;
              emitChanged();
            }
            const updates = await client.getUpdates(
              {
                ...(config.lastUpdateId !== null ? { offset: config.lastUpdateId + 1 } : {}),
                timeout: pollTimeoutSeconds,
                allowedUpdates: ['message'],
              },
              controller.signal,
            );
            if (generation !== pollGeneration || controller.signal.aborted) break;

            lastPollAt = new Date(ctx.now()).toISOString();
            const stateChanged = !connected || lastError !== null;
            connected = true;
            lastError = null;
            backoffMs = initialBackoffMs;
            if (stateChanged) emitChanged();

            let advanced = false;
            for (const update of updates) {
              if (generation !== pollGeneration || controller.signal.aborted) break;
              if (config.lastUpdateId === null || update.update_id > config.lastUpdateId) {
                config.lastUpdateId = update.update_id;
                advanced = true;
              }
              if (update.message) await handleIncomingMessage(client, update.message, controller.signal);
            }
            if (advanced) await persistConfig().catch(() => {});
          } catch (error) {
            if (stopped || generation !== pollGeneration || controller.signal.aborted) break;
            const rawMsg = error instanceof Error ? error.message : String(error);
            lastError = redactTelegramToken(rawMsg, botToken).slice(0, 1_000);
            connected = false;
            emitChanged();
            await sleepAbortable(backoffMs, controller.signal);
            backoffMs = Math.min(backoffMs * 2, maxBackoffMs);
          }
        }
      })();

      pollPromise = loop;
      void loop.finally(() => {
        if (pollPromise === loop) pollPromise = null;
        if (pollController === controller) pollController = null;
      });
    }

    const telegramSendTool = createTelegramSendTool({
      ctx,
      getConfig: () => config,
      sendToChats,
    });

    const api: ChannelsApi = {
      status: () => currentStatus(),
      deliveryTargets: reply => [
        ...(config.enabled && config.botToken ? config.allowedChatIds : []),
        ...feishu.targets(reply),
      ],
      sendToOwner: async (text, sendOptions) => {
        const address = sendOptions?.chatId?.trim();
        if (address?.startsWith(FEISHU_PREFIX)) return feishu.sendOwner(text, address, sendOptions?.progress);
        const telegram = config.enabled && config.botToken ? config.allowedChatIds : [];
        if (address) return telegram.includes(address)
          ? sendToChats(text, [address], sendOptions?.progress)
          : { sentCount: 0, chatIds: [], deferred: true };
        if (!telegram.length) return feishu.sendOwner(text);
        const result = await sendToChats(text, telegram);
        if (!feishu.targets().length) return result;
        const other = await feishu.sendOwner(text);
        return {
          ...result, sentCount: result.sentCount + other.sentCount,
          chatIds: [...result.chatIds, ...other.chatIds],
          ...(other.deferred ? { deferred: true } : {}),
          ...(other.failedChatIds ? { failedChatIds: [...result.failedChatIds ?? [], ...other.failedChatIds] } : {}),
        };
      },
    };

    return {
      name: 'channels',
      rootOnly: true,
      description: 'Telegram long polling and Feishu WebSocket channels with pairing and owner delivery.',
      api,
      sections: [section('channels', () => renderChannelsSection(config) +
        (feishu.targets(true).length ? '\nUse tool_search to find feishu_send when the owner requests delivery to Feishu.' : ''))],
      tools: [telegramSendTool, feishu.tool],
      methods: serve(channelsContract, {
        feishuStatus: async () => feishu.status(),
        configureFeishu: input => configQueue(() => feishu.configure(input)),
        startFeishuPairing: async () => feishu.pair(),
        status: async () => currentStatus(),
        configure: input =>
          configQueue(async () => {
            const pollChanged = applyConfigurePatch(config, input);
            await persistConfig();
            if (pollChanged) {
              lastError = null;
              await stopPolling();
              if (!stopped && config.enabled && config.botToken) startPolling();
            }
            emitChanged();
            return currentStatus();
          }),
        startPairing: async () => {
          const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
          const expiresAtMs = ctx.now() + PAIRING_TTL_MS;
          pendingPairingCode = code;
          pairingExpiresAtMs = expiresAtMs;
          emitChanged();
          return PairingSessionSchema.parse({ code, expiresAt: new Date(expiresAtMs).toISOString() });
        },
        sendMessage: async ({ text, chatId }) => {
          if (!config.botToken) throw new ModuleError('telegram_not_configured');
          const targets = chatId ? [chatId] : config.allowedChatIds;
          if (targets.length === 0) throw new ModuleError('no_paired_chats');
          const result = await sendToChats(text, targets);
          return { ok: result.sentCount > 0, sentCount: result.sentCount, chatIds: result.chatIds };
        },
        testConnection: async ({ botToken, apiBaseUrl }) => {
          const token = botToken?.trim() || config.botToken;
          if (!token) return { ok: false, botUsername: null, error: 'bot_token_not_configured' };
          const base =
            apiBaseUrl === undefined
              ? config.apiBaseUrl
              : apiBaseUrl === null || apiBaseUrl.trim() === ''
                ? null
                : normalizeApiBaseUrl(apiBaseUrl);
          try {
            const me = await makeClient(token, base).getMe(shutdownController.signal);
            const username = me.username ?? null;
            if (!botToken && config.botUsername !== username) {
              config.botUsername = username;
              await persistConfig();
              emitChanged();
            }
            return { ok: true, botUsername: username, error: null };
          } catch (error) {
            const rawMsg = error instanceof Error ? error.message : String(error);
            return {
              ok: false,
              botUsername: null,
              error: redactTelegramToken(rawMsg, token).slice(0, 1_000),
            };
          }
        },
        disconnect: ({ clearToken }) =>
          configQueue(async () => {
            await stopPolling();
            config.enabled = false;
            connected = false;
            lastPollAt = null;
            lastError = null;
            pendingPairingCode = null;
            pairingExpiresAtMs = null;
            if (clearToken) {
              config.botToken = null;
              config.botUsername = null;
            }
            await persistConfig();
            emitChanged();
            return currentStatus();
          }),
      }),
      async start() {
        stopped = false;
        shutdownController = new AbortController();
        await feishu.load(configPath);
        const loaded = await loadChannelsConfig(configPath);
        config = loaded.config;
        lastError = loaded.error;
      },
      ready() {
        if (!stopped) feishu.connect();
        if (!stopped && config.enabled && config.botToken) startPolling();
      },
      async stop() {
        stopped = true;
        shutdownController.abort();
        feishu.disconnect();
        await stopPolling();
      },
    };
  });
}

export default channelsModule();
