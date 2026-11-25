import { randomInt } from 'node:crypto';
import { join } from 'node:path';
import { ModuleError, serve } from '@wivyn/protocol';
import {
  defineModule,
  defineTool,
  type ModuleContext,
  type ModuleTool,
  section,
  Type,
} from '../../runtime/module.js';
import { createSerialQueue } from '../../runtime/serial-queue.js';
import type { AutomationRun } from '../automations/schema.js';
import {
  applyConfigurePatch,
  ChannelIncomingEventSchema,
  channelsContract,
  defaultTelegramConfig,
  formatAutomationRunMessage,
  formatScheduleOverview,
  formatTelegramStatusSummary,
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
  type TelegramClient,
  type TelegramMessage,
} from './telegram.js';

export type ChannelsApi = {
  status(): TelegramStatus;
  sendToOwner(text: string): Promise<{ sentCount: number; chatIds: string[] }>;
};

declare module '../../runtime/module.js' {
  interface ModuleApis {
    channels: ChannelsApi;
  }
}

export type ChannelsModuleOptions = {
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
    let unsubscribeAutomations = () => {};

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
        allowedChatIds: [...config.allowedChatIds],
        activeConversationId: config.activeConversationId,
        forwardReminders: config.forwardReminders,
        forwardAutomations: config.forwardAutomations,
        lastPollAt,
        lastError,
        pendingPairingCode,
        pairingExpiresAt: pairingExpiresAtMs !== null ? new Date(pairingExpiresAtMs).toISOString() : null,
      });
    };

    const persistConfig = () => persistQueue(() => saveChannelsConfig(configPath, config));

    const makeClient = (botToken: string, apiBaseUrl: string | null): TelegramClient =>
      createTelegramClient({
        botToken,
        apiBaseUrl,
        ...(options.requestTimeoutMs !== undefined ? { requestTimeoutMs: options.requestTimeoutMs } : {}),
      });

    async function sendToChats(
      text: string,
      targets: readonly string[],
    ): Promise<{ sentCount: number; chatIds: string[] }> {
      if (!config.botToken || targets.length === 0) return { sentCount: 0, chatIds: [] };
      const client = makeClient(config.botToken, config.apiBaseUrl);
      const chatIds: string[] = [];
      let sentCount = 0;
      for (const chatId of targets) {
        const count = await sendChunkedText(client, chatId, text, shutdownController.signal);
        if (count > 0) {
          chatIds.push(chatId);
          sentCount += count;
        }
      }
      return { sentCount, chatIds };
    }

    const askConversation = (text: string, signal: AbortSignal) =>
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
      });

    async function handleOwnerSlash(
      client: TelegramClient,
      chatId: string,
      command: string,
      args: string,
      signal: AbortSignal,
    ): Promise<boolean> {
      if (command === 'today') {
        const reply = ctx.has('schedule')
          ? formatScheduleOverview(ctx.use('schedule').overview({ days: 1 }))
          : 'Schedule module is not available.';
        await sendChunkedText(client, chatId, reply, signal);
        return true;
      }
      if (command === 'capture') {
        if (!args) {
          await sendChunkedText(client, chatId, 'Usage: /capture <task or reminder text>', signal);
          return true;
        }
        if (!ctx.has('schedule')) {
          await sendChunkedText(client, chatId, 'Schedule module is not available.', signal);
          return true;
        }
        const saved = ctx.use('schedule').captureItems([
          {
            kind: 'task',
            title: args.slice(0, 300),
            source: 'telegram',
            sourceSnippet: args.slice(0, 1_000),
          },
        ]).items[0];
        const ack = saved ? `Captured: "${saved.title}" (${saved.kind})` : 'Captured.';
        await sendChunkedText(client, chatId, ack, signal);
        return true;
      }
      if (command === 'status') {
        let activeAutomations: number | undefined;
        if (ctx.has('automations')) {
          try {
            activeAutomations = ctx.use('automations').list({ includeDisabled: false }).length;
          } catch {
            activeAutomations = undefined;
          }
        }
        const summary = formatTelegramStatusSummary(currentStatus(), activeAutomations);
        await sendChunkedText(client, chatId, summary, signal);
        return true;
      }
      return false;
    }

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

      if (slash && (await handleOwnerSlash(client, chatId, slash.command, slash.args, signal))) return;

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
      const reply = await askConversation(text, signal);
      if (reply && !signal.aborted) await sendChunkedText(client, chatId, reply, signal);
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
        let verified = Boolean(config.botUsername);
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

    async function handleAutomationCompleted(run: AutomationRun): Promise<void> {
      if (stopped || !config.enabled || !config.forwardAutomations || !config.botToken) return;
      if (config.allowedChatIds.length === 0) return;
      if (run.status !== 'succeeded' && run.status !== 'failed') return;
      let name: string | undefined;
      if (ctx.has('automations')) {
        try {
          const all = ctx.use('automations').list({ includeDisabled: true });
          name = all.find(a => a.id === run.automationId)?.name;
        } catch {
          name = undefined;
        }
      }
      await sendToChats(formatAutomationRunMessage(run, name), config.allowedChatIds);
    }

    function renderChannelsSection(): string {
      const botTag = config.botUsername ? ` (@${config.botUsername})` : '';
      const pairedCount = config.allowedChatIds.length;
      if (config.enabled && config.botToken && pairedCount > 0) {
        return (
          `Telegram off-desk channel: ${connected ? 'connected' : 'enabled'}${botTag}, ${pairedCount} paired chat(s) ` +
          `(forward: automations=${config.forwardAutomations ? 'on' : 'off'}, reminders=${config.forwardReminders ? 'on' : 'off'}). ` +
          'Call `tool_search({ query: "telegram" })` then `telegram_send` only when asked to message Telegram. ' +
          'Phone commands: `/today`, `/capture <text>`, `/status`, or direct chat.'
        );
      }
      const status = config.botToken
        ? `configured${botTag} (${!config.enabled ? 'disabled' : 'unpaired'})`
        : 'not configured';
      return `Telegram off-desk channel: ${status} (setup in Settings -> 离桌通道; phone commands: \`/today\`, \`/capture <text>\`, \`/status\`).`;
    }

    const telegramSendTool: ModuleTool = {
      ...defineTool({
        name: 'telegram_send',
        description:
          'Send a text message to the owner on their paired Telegram chat(s). Use only when the owner asks to message their phone/Telegram or deliver an off-desk update.',
        replay: 'unsafe',
        parameters: Type.Object({
          text: Type.String({
            minLength: 1,
            maxLength: 16_000,
            description: 'Message text to deliver to the owner via Telegram.',
          }),
        }),
        async execute(input) {
          const text = input.text.trim();
          if (!text) {
            return {
              isError: true,
              output: [{ type: 'text', text: 'message_text_required' }],
            };
          }
          if (!config.enabled || !config.botToken) {
            return {
              isError: true,
              output: [
                {
                  type: 'text',
                  text: 'telegram_not_connected: enable and configure Telegram in Settings -> 离桌通道 first.',
                },
              ],
            };
          }
          if (config.allowedChatIds.length === 0) {
            return {
              isError: true,
              output: [
                {
                  type: 'text',
                  text: 'no_paired_chats: pair an owner Telegram chat in Settings -> 离桌通道 first.',
                },
              ],
            };
          }
          try {
            const result = await sendToChats(text, config.allowedChatIds);
            return {
              output: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    ok: result.sentCount > 0,
                    sentCount: result.sentCount,
                    chatIds: result.chatIds,
                  }),
                },
              ],
            };
          } catch (error) {
            const rawMsg = error instanceof Error ? error.message : String(error);
            return {
              isError: true,
              output: [
                {
                  type: 'text',
                  text: `telegram_send_failed: ${redactTelegramToken(rawMsg, config.botToken).slice(0, 500)}`,
                },
              ],
            };
          }
        },
      }),
      deferred: true as const,
      effect: 'none',
      mutatesState: true,
    };

    const api: ChannelsApi = {
      status: () => currentStatus(),
      sendToOwner: async text =>
        config.enabled && config.botToken && config.allowedChatIds.length > 0
          ? sendToChats(text, config.allowedChatIds)
          : { sentCount: 0, chatIds: [] },
    };

    return {
      name: 'channels',
      rootOnly: true,
      description: 'Telegram off-desk channel: long polling, pairing, slash commands, and forwarding.',
      api,
      sections: [section('channels', () => renderChannelsSection())],
      tools: [telegramSendTool],
      methods: serve(channelsContract, {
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
          return { ok: result.sentCount > 0, ...result };
        },
        testConnection: async ({ botToken, apiBaseUrl }) => {
          const token = botToken?.trim() || config.botToken;
          if (!token) return { ok: false, botUsername: null, error: 'bot_token_not_configured' };
          const base =
            apiBaseUrl === undefined
              ? config.apiBaseUrl
              : apiBaseUrl === null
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
        const loaded = await loadChannelsConfig(configPath);
        config = loaded.config;
        lastError = loaded.error;
        if (ctx.has('automations')) {
          unsubscribeAutomations = ctx.use('automations').onRunCompleted(run => {
            void handleAutomationCompleted(run).catch(() => {});
          });
        }
      },
      ready() {
        if (!stopped && config.enabled && config.botToken) startPolling();
      },
      async stop() {
        stopped = true;
        unsubscribeAutomations();
        unsubscribeAutomations = () => {};
        shutdownController.abort();
        await stopPolling();
      },
    };
  });
}

export default channelsModule();
