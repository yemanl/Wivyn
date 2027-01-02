import { z } from 'zod';
import { defineContract } from '../wire/contract.js';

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

/** Off-desk messaging channels (Telegram); bot tokens go in and are never returned. */
export const channels = defineContract({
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

// The native client still uses the Telegram contract above. Core clients opt into
// these additive methods through the package entry point.
const feishuIds = z.array(z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/)).max(50);
const feishuSettings = z.strictObject({
  enabled: z.boolean(),
  domain: z.enum(['feishu', 'lark']),
  ownerOpenIds: feishuIds,
  ownerChatIds: feishuIds,
  allowedGroupChatIds: feishuIds,
  activeConversationId: z.uuid().nullable(),
  proactive: z.boolean(),
});
const feishuStatus = feishuSettings.extend({
  configured: z.boolean(),
  connected: z.boolean(),
  lastError: z.string().nullable(),
});
export const feishuConfig = feishuSettings.extend({
  appId: z.string().trim().min(1).max(200).nullable(),
  appSecret: z.string().trim().min(1).max(512).nullable(),
}).partial();
export type FeishuStatus = z.output<typeof feishuStatus>;

export function messagingChannels() {
  return defineContract({
    name: channels.name,
    events: channels.events,
    methods: {
      ...channels.methods,
      feishuStatus: { input: z.strictObject({}), output: feishuStatus },
      configureFeishu: { input: feishuConfig, output: feishuStatus },
      startFeishuPairing: { input: z.strictObject({}), output: PairingSessionSchema },
    },
  });
}
