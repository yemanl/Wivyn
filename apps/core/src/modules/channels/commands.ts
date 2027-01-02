import { randomUUID } from 'node:crypto';
import type { FeishuStatus } from '@wivyn/protocol';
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

export type FeishuSectionInfo = Pick<
  FeishuStatus,
  'configured' | 'enabled' | 'domain' | 'ownerOpenIds' | 'ownerChatIds' | 'allowedGroupChatIds'
>;

function renderFeishuLine(feishu: FeishuSectionInfo): string {
  const domainTag = feishu.domain === 'lark' ? ' (Lark)' : '';
  const ownerCount = Math.max(feishu.ownerOpenIds.length, feishu.ownerChatIds.length);
  const dmChatCount = feishu.ownerChatIds.length;
  const groupCount = feishu.allowedGroupChatIds.length;
  const groupPart = groupCount > 0 ? `, ${groupCount} allowed group(s)` : '';

  // Keep the prompt section cache-stable across transient WebSocket reconnects (ADR-0038 §4):
  // omit live connectivity flips and surface only static configured readiness (never appId/appSecret).
  if (feishu.enabled && feishu.configured) {
    if (ownerCount > 0 || dmChatCount > 0) {
      return (
        `Feishu off-desk channel: enabled${domainTag}, ${ownerCount} paired owner(s), ` +
        `${dmChatCount} DM chat(s)${groupPart}. ` +
        'Call `tool_search({ query: "feishu" })` then `feishu_send` only when asked to deliver to Feishu.'
      );
    }
    return `Feishu off-desk channel: enabled${domainTag} (unpaired${groupPart}; pair via \`wivyn feishu pair\`).`;
  }
  if (feishu.configured) {
    return `Feishu off-desk channel: configured${domainTag} (disabled).`;
  }
  return 'Feishu off-desk channel: not configured.';
}

export function renderChannelsSection(config: StoredTelegramConfig, feishu?: FeishuSectionInfo): string {
  const botTag = config.botUsername ? ` (@${config.botUsername})` : '';
  const pairedCount = config.allowedChatIds.length;
  const telegramLine =
    config.enabled && config.botToken && pairedCount > 0
      ? // Keep the prompt section cache-stable across transient polling reconnects (ADR-0038 §4):
        // omit live connectivity flips and surface only static configured readiness.
        `Telegram off-desk channel: enabled${botTag}, ${pairedCount} paired chat(s). ` +
        'Call `tool_search({ query: "telegram" })` then `telegram_send` only when asked to message Telegram. ' +
        'Phone commands: `/today`, `/capture <text>`, `/status`, or direct chat.'
      : `Telegram off-desk channel: ${
          config.botToken ? `configured${botTag} (${!config.enabled ? 'disabled' : 'unpaired'})` : 'not configured'
        } (setup in Settings -> Off-Desk Channels; commands: \`/today\`, \`/capture <text>\`, \`/status\`).`;

  return feishu ? `${telegramLine}\n${renderFeishuLine(feishu)}` : telegramLine;
}

export function createTelegramSendTool(opts: {
  ctx: ModuleContext;
  getConfig: () => StoredTelegramConfig;
  sendToChats: (
    text: string,
    targets: readonly string[],
  ) => Promise<{ sentCount: number; chatIds: string[]; failedChatIds?: string[]; errors?: Record<string, string> }>;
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
      async execute(input, call) {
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
                text: 'telegram_not_connected: enable and configure Telegram in Settings -> Off-Desk Channels first.',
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
                text: 'no_paired_chats: pair an owner Telegram chat in Settings -> Off-Desk Channels first.',
              },
            ],
          };
        }

        const convApi = opts.ctx.has('conversations') ? opts.ctx.use('conversations') : undefined;
        const prov =
          convApi && typeof convApi.provenanceOf === 'function'
            ? await convApi.provenanceOf(call.conversationId, call.taskId)
            : undefined;
        const isConfirmedOwner = prov?.provenance === 'owner' && prov.rootRequestId && !prov.childConversationId;
        if (!isConfirmedOwner) {
          if (!opts.ctx.has('proactivity')) {
            return {
              isError: true,
              output: [{ type: 'text', text: 'owner_provenance_required' }],
            };
          }
          const callId = call.callId || randomUUID();
          const routineId = prov?.routine?.automationId;
          const taskId = prov?.report?.taskId;
          const pulse = prov?.provenance === 'pulse';
          const sourceKind = routineId ? 'routine' : taskId ? 'task' : pulse ? 'presence' : 'system';
          const gated = opts.ctx.use('proactivity').submit({
            dedupKey: `telegram_send:${callId}`,
            sourceKind,
            contributorTaskIds: prov?.report?.contributors?.map(c => c.taskId),
            sourceId: taskId ?? prov?.routine?.runId ?? callId,
            automationId: routineId,
            unresolvedOrigin: !prov?.rootRequestId || (!routineId && !taskId && !pulse),
            topic: pulse ? 'presence' : taskId ? 'tasks' : null,
            urgency: 'normal',
            restrictToChannels: ['telegram'],
            title: prov?.routine?.name ?? 'Telegram message',
            body: text,
            telegramText: text,
            telegramPerChatTexts: Object.fromEntries(config.allowedChatIds.map(id => [id, text])),
            conversationId: prov?.rootConversationId ?? null,
            requestId: prov?.rootRequestId ?? null,
          });
          const outcome = await gated.delivery;
          const delivered = outcome.deliveredChatIds.length > 0;
          const failed = outcome.decision === 'failed' || outcome.failedChatIds.length > 0;
          return {
            ...(failed ? { isError: true } : {}),
            output: [
              {
                type: 'text',
                text: JSON.stringify({
                  ok: delivered && !failed,
                  gated: true,
                  decision: outcome.decision,
                  reason: outcome.reason,
                  ledgerId: gated.ledgerId,
                  sentCount: outcome.sentCount ?? 0,
                  chatIds: outcome.deliveredChatIds,
                  ...(outcome.failedChatIds.length > 0 ? { failedChatIds: outcome.failedChatIds } : {}),
                }),
              },
            ],
          };
        }

        try {
          const result = await opts.sendToChats(text, config.allowedChatIds);
          if (!result.chatIds.length && !result.sentCount && result.errors && Object.keys(result.errors).length > 0) {
            const firstErr = Object.values(result.errors)[0] ?? 'unknown_error';
            return {
              isError: true,
              output: [{ type: 'text', text: `telegram_send_failed: ${firstErr}` }],
            };
          }
          return {
            ...(result.failedChatIds?.length ? { isError: true } : {}),
            output: [
              {
                type: 'text',
                text: JSON.stringify({
                  ok: result.chatIds.length > 0 && !result.failedChatIds?.length,
                  sentCount: result.sentCount,
                  chatIds: result.chatIds,
                  ...(result.failedChatIds && result.failedChatIds.length > 0
                    ? { failedChatIds: result.failedChatIds }
                    : {}),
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
  };
}
