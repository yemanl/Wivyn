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
