import { readFile } from 'node:fs/promises';
import { defineContract, ModuleError } from '@wivyn/protocol';
import { z } from 'zod';
import { atomicWriteFile } from '../../runtime/atomic-file.js';
import type { AutomationRun } from '../automations/schema.js';
import type { ScheduleOverview } from '../schedule/schema.js';

export const DEFAULT_TELEGRAM_API_BASE_URL = 'https://api.telegram.org';
export const PAIRING_TTL_MS = 10 * 60_000;
export const TELEGRAM_MAX_CHUNK_CHARS = 3_900;

export const ChannelKindSchema = z.enum(['telegram']);
export type ChannelKind = z.infer<typeof ChannelKindSchema>;

export const TelegramStatusSchema = z.strictObject({
  enabled: z.boolean(),
  connected: z.boolean(),
  tokenConfigured: z.boolean(),
  botUsername: z.string().max(200).nullable(),
  apiBaseUrl: z.string().max(2_048).nullable(),
  allowedChatIds: z.array(z.string().min(1).max(64)).max(50),
  activeConversationId: z.string().min(1).max(200).nullable(),
  forwardReminders: z.boolean(),
  forwardAutomations: z.boolean(),
  lastPollAt: z.iso.datetime().nullable(),
  lastError: z.string().max(1_000).nullable(),
  pendingPairingCode: z.string().min(1).max(32).nullable(),
  pairingExpiresAt: z.iso.datetime().nullable(),
});
export type TelegramStatus = z.infer<typeof TelegramStatusSchema>;

export const PairingSessionSchema = z.strictObject({
  code: z.string().min(1).max(32),
  expiresAt: z.iso.datetime(),
});
export type PairingSession = z.infer<typeof PairingSessionSchema>;

export const ChannelIncomingEventSchema = z.strictObject({
  channel: z.enum(['telegram']),
  chatId: z.string().min(1).max(64),
  senderName: z.string().max(200),
  preview: z.string().max(200),
  at: z.iso.datetime(),
});
export type ChannelIncomingEvent = z.infer<typeof ChannelIncomingEventSchema>;

export const channelsContract = defineContract({
  name: 'channels',
  methods: {
    status: {
      input: z.strictObject({}),
      output: TelegramStatusSchema,
    },
    configure: {
      input: z.strictObject({
        enabled: z.boolean().optional(),
        botToken: z.string().min(1).max(512).nullable().optional(),
        allowedChatIds: z.array(z.string().min(1).max(64)).max(50).optional(),
        forwardReminders: z.boolean().optional(),
        forwardAutomations: z.boolean().optional(),
        apiBaseUrl: z.string().max(2_048).nullable().optional(),
        activeConversationId: z.string().min(1).max(200).nullable().optional(),
      }),
      output: TelegramStatusSchema,
    },
    startPairing: {
      input: z.strictObject({}),
      output: PairingSessionSchema,
    },
    sendMessage: {
      input: z.strictObject({
        text: z.string().min(1).max(16_000),
        chatId: z.string().min(1).max(64).optional(),
      }),
      output: z.strictObject({
        ok: z.boolean(),
        sentCount: z.number().int().min(0),
        chatIds: z.array(z.string().min(1).max(64)).max(50),
      }),
    },
    testConnection: {
      input: z.strictObject({
        botToken: z.string().min(1).max(512).optional(),
        apiBaseUrl: z.string().max(2_048).nullable().optional(),
      }),
      output: z.strictObject({
        ok: z.boolean(),
        botUsername: z.string().max(200).nullable(),
        error: z.string().max(1_000).nullable(),
      }),
    },
    disconnect: {
      input: z.strictObject({
        clearToken: z.boolean().optional(),
      }),
      output: TelegramStatusSchema,
    },
  },
  events: {
    changed: z.strictObject({}),
    incoming: ChannelIncomingEventSchema,
  },
});

export type ConfigureTelegramInput = z.input<typeof channelsContract.methods.configure.input>;

export type StoredTelegramConfig = {
  enabled: boolean;
  botToken: string | null;
  botUsername: string | null;
  allowedChatIds: string[];
  activeConversationId: string | null;
  forwardReminders: boolean;
  forwardAutomations: boolean;
  apiBaseUrl: string | null;
  lastUpdateId: number | null;
};

export function defaultTelegramConfig(): StoredTelegramConfig {
  return {
    enabled: false,
    botToken: null,
    botUsername: null,
    allowedChatIds: [],
    activeConversationId: null,
    forwardReminders: true,
    forwardAutomations: true,
    apiBaseUrl: null,
    lastUpdateId: null,
  };
}

export function normalizeApiBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ModuleError('invalid_api_base_url');
  }
  if (parsed.username || parsed.password) {
    throw new ModuleError('invalid_api_base_url');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new ModuleError('invalid_api_base_url');
  }
  return parsed.href.replace(/\/+$/, '');
}

export function normalizeChatIds(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= 50) break;
  }
  return out;
}

export function parseStoredChannelsFile(raw: string): StoredTelegramConfig {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new ModuleError('invalid_channels_config');
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    throw new ModuleError('invalid_channels_config');
  }
  const root = json as Record<string, unknown>;
  const tg = (
    root.telegram && typeof root.telegram === 'object' && !Array.isArray(root.telegram) ? root.telegram : root
  ) as Record<string, unknown>;

  const defaults = defaultTelegramConfig();
  const botToken = typeof tg.botToken === 'string' && tg.botToken.trim() ? tg.botToken.trim() : null;
  const botUsername =
    typeof tg.botUsername === 'string' && tg.botUsername.trim() ? tg.botUsername.trim().slice(0, 200) : null;
  const activeConversationId =
    typeof tg.activeConversationId === 'string' && tg.activeConversationId.trim()
      ? tg.activeConversationId.trim().slice(0, 200)
      : null;
  const apiBaseUrl =
    typeof tg.apiBaseUrl === 'string' && tg.apiBaseUrl.trim() ? normalizeApiBaseUrl(tg.apiBaseUrl) : null;
  const allowedChatIds = Array.isArray(tg.allowedChatIds)
    ? normalizeChatIds(tg.allowedChatIds.filter((v): v is string => typeof v === 'string'))
    : [];
  const lastUpdateId =
    typeof tg.lastUpdateId === 'number' && Number.isInteger(tg.lastUpdateId) && tg.lastUpdateId >= 0
      ? tg.lastUpdateId
      : null;

  return {
    enabled: typeof tg.enabled === 'boolean' ? tg.enabled : defaults.enabled,
    botToken,
    botUsername,
    allowedChatIds,
    activeConversationId,
    forwardReminders:
      typeof tg.forwardReminders === 'boolean' ? tg.forwardReminders : defaults.forwardReminders,
    forwardAutomations:
      typeof tg.forwardAutomations === 'boolean' ? tg.forwardAutomations : defaults.forwardAutomations,
    apiBaseUrl,
    lastUpdateId,
  };
}

function shortTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function formatScheduleOverview(overview: ScheduleOverview): string {
  const lines: string[] = [`Today (${overview.date}):`];
  const events = overview.items.filter(item => item.kind === 'event');
  const tasks = overview.items.filter(item => item.kind === 'task');

  if (events.length > 0) {
    lines.push('Events:');
    for (const ev of events) {
      const time =
        ev.startAt && ev.endAt
          ? `${shortTime(ev.startAt)}-${shortTime(ev.endAt)} `
          : ev.startAt
            ? `${shortTime(ev.startAt)} `
            : '';
      const loc = ev.location ? ` @ ${ev.location}` : '';
      lines.push(`- ${time}${ev.title}${loc}`);
    }
  }

  if (overview.blocks.length > 0) {
    lines.push('Time blocks:');
    for (const block of overview.blocks) {
      lines.push(`- ${shortTime(block.startAt)}-${shortTime(block.endAt)} ${block.title} [${block.status}]`);
    }
  }

  if (overview.deadlines.length > 0) {
    lines.push('Deadlines:');
    for (const ddl of overview.deadlines) {
      const due = ddl.dueAt ? `${ddl.dueAt.slice(0, 10)} ${shortTime(ddl.dueAt)} ` : '';
      lines.push(`- [${ddl.priority}] ${due}${ddl.title}`);
    }
  }

  if (tasks.length > 0) {
    lines.push('Tasks:');
    for (const task of tasks) {
      lines.push(`- [${task.priority}] ${task.title}`);
    }
  }

  if (lines.length === 1) {
    lines.push('No scheduled events, blocks, or upcoming deadlines.');
  }
  return lines.join('\n');
}

export function formatAutomationRunMessage(run: AutomationRun, automationName?: string): string {
  const label = automationName ? `${automationName}` : run.automationId;
  if (run.status === 'succeeded') {
    const body = run.summary?.trim() || 'Completed.';
    const branchLine = run.stagedBranch ? `\nStaged branch: ${run.stagedBranch}` : '';
    return `[Automation succeeded] ${label}\n${body}${branchLine}`;
  }
  const detail = run.error?.trim() || run.reason?.trim() || 'Execution failed.';
  return `[Automation failed] ${label}\n${detail}`;
}

export function formatTelegramStatusSummary(status: TelegramStatus, activeAutomations?: number): string {
  const lines = [
    'Wivyn Telegram Status:',
    `- Bot: ${status.botUsername ? `@${status.botUsername}` : 'connected'}`,
    `- Connected: ${status.connected ? 'yes' : 'no'}`,
    `- Paired chats: ${status.allowedChatIds.length}`,
    `- Active conversation: ${status.activeConversationId ?? 'none'}`,
    `- Forward automations: ${status.forwardAutomations ? 'on' : 'off'}`,
    `- Forward reminders: ${status.forwardReminders ? 'on' : 'off'}`,
  ];
  if (activeAutomations !== undefined) {
    lines.push(`- Active automations: ${activeAutomations}`);
  }
  return lines.join('\n');
}

export async function loadChannelsConfig(
  configPath: string,
): Promise<{ config: StoredTelegramConfig; error: string | null }> {
  try {
    return { config: parseStoredChannelsFile(await readFile(configPath, 'utf8')), error: null };
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { config: defaultTelegramConfig(), error: null };
    }
    return { config: defaultTelegramConfig(), error: 'invalid_channels_config' };
  }
}

export function saveChannelsConfig(configPath: string, config: StoredTelegramConfig): Promise<void> {
  const snapshot: StoredTelegramConfig = { ...config, allowedChatIds: [...config.allowedChatIds] };
  return atomicWriteFile(configPath, `${JSON.stringify({ telegram: snapshot }, null, 2)}\n`, {
    mode: 0o600,
  });
}

export function applyConfigurePatch(
  config: StoredTelegramConfig,
  input: z.output<typeof channelsContract.methods.configure.input>,
): boolean {
  let pollChanged = false;
  if (input.apiBaseUrl !== undefined) {
    const trimmed = input.apiBaseUrl === null ? '' : input.apiBaseUrl.trim();
    const nextBase = trimmed === '' ? null : normalizeApiBaseUrl(trimmed);
    if (config.apiBaseUrl !== nextBase) {
      config.apiBaseUrl = nextBase;
      pollChanged = true;
    }
  }
  if (input.botToken !== undefined) {
    const nextToken = input.botToken === null ? null : input.botToken.trim();
    if (nextToken === '') throw new ModuleError('invalid_input');
    if (config.botToken !== nextToken) {
      config.botToken = nextToken;
      config.botUsername = null;
      pollChanged = true;
    }
  }
  if (input.enabled !== undefined && config.enabled !== input.enabled) {
    config.enabled = input.enabled;
    pollChanged = true;
  }
  if (input.allowedChatIds !== undefined) config.allowedChatIds = normalizeChatIds(input.allowedChatIds);
  if (input.forwardReminders !== undefined) config.forwardReminders = input.forwardReminders;
  if (input.forwardAutomations !== undefined) config.forwardAutomations = input.forwardAutomations;
  if (input.activeConversationId !== undefined) config.activeConversationId = input.activeConversationId;
  return pollChanged;
}
