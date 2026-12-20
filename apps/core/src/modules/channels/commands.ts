import { defineTool, type ModuleContext, type ModuleTool, Type } from '../../runtime/module.js';
import {
  formatScheduleOverview,
  formatTelegramStatusSummary,
  type StoredTelegramConfig,
  type TelegramStatus,
} from './schema.js';
import { redactTelegramToken, sendChunkedText, type TelegramClient } from './telegram.js';

export async function handleOwnerSlash(opts: {
  ctx: ModuleContext;
  client: TelegramClient;
  chatId: string;
  command: string;
  args: string;
  signal: AbortSignal;
  currentStatus: () => TelegramStatus;
}): Promise<boolean> {
  const { ctx, client, chatId, command, args, signal, currentStatus } = opts;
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

export function renderChannelsSection(config: StoredTelegramConfig, connected: boolean): string {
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

export function createTelegramSendTool(opts: {
  getConfig: () => StoredTelegramConfig;
  sendToChats: (text: string, targets: readonly string[]) => Promise<{ sentCount: number; chatIds: string[] }>;
}): ModuleTool {
  return {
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
        const config = opts.getConfig();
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
          const result = await opts.sendToChats(text, config.allowedChatIds);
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
}
