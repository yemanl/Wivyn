import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  AttachmentPathSchema,
  ConversationMetadataSchema,
  FILE_ATTACHMENT_LIMITS,
  type QueueMode,
  QueueModeSchema,
  SubmissionSchema,
  ThinkingLevelSchema,
  type ThinkingLevel,
} from '@wivyn/protocol';
import { defineDoc } from '../../runtime/module.js';

/** Every conversation starts with this title; only a conversation still carrying it is named automatically. */
export const DEFAULT_TITLE = 'Conversation';

/** How a request a fork carried over settled in the conversation it came from. */
export type Inherited = { entry: number; status: 'answered' | 'failed' | 'cancelled' };
/**
 * A conversation's admitted messages by request ID, oldest first. Its `conversationId` maps it to the public ID. A
 * request a fork carried over is `inherited`: its message is already in the history at `entry` and it settled as
 * `status`, so it is never submitted again.
 */
export type AdmittedSnapshot = {
  projectCwd?: string | null;
  model?: { provider: string; modelId: string };
  thinkingLevel?: ThinkingLevel;
};

export const AdmittedSnapshotSchema = z.strictObject({
  projectCwd: z.string().min(1).max(4096).nullable().optional(),
  model: z
    .strictObject({ provider: z.string().min(1).max(100), modelId: z.string().min(1).max(200) })
    .optional(),
  thinkingLevel: ThinkingLevelSchema.optional(),
});

// Legacy Admissions rows written before the rename may still store 'steer'.
const LedgerModeSchema = z.preprocess(
  value => (value === 'steer' ? 'interject' : value),
  QueueModeSchema,
);

export const LedgerSchema = z.strictObject({
  conversationId: SubmissionSchema.shape.conversationId,
  requests: z.array(
    z.strictObject({
      admittedAt: z.number().int().optional(),
      requestId: SubmissionSchema.shape.requestId,
      message: SubmissionSchema.shape.message,
      images: z.number().int().positive().optional(),
      files: z.array(AttachmentPathSchema).min(1).max(FILE_ATTACHMENT_LIMITS.count).optional(),
      mode: LedgerModeSchema.optional(),
      inherited: z
        .strictObject({
          entry: z.number().int().nonnegative(),
          status: z.enum(['answered', 'failed', 'cancelled']),
        })
        .optional(),
      snapshot: AdmittedSnapshotSchema.optional(),
      origin: z.literal('pulse').optional(),
    }),
  ),
});
export type Ledger = z.output<typeof LedgerSchema>;
export const Admissions = defineDoc<{
  conversationId: string;
  requests: {
    admittedAt?: number;
    requestId: string;
    message: string;
    images?: number;
    files?: string[];
    mode?: QueueMode;
    origin?: 'pulse';
    inherited?: Inherited;
    snapshot?: AdmittedSnapshot;
  }[];
}>({
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
  kind: 'wivyn.admissions',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  initial: () => ({ conversationId: randomUUID(), requests: [] }),
});

/**
 * Public conversation metadata by public ID, with the native Pi Durable ID behind each. The root comes first. A child
 * conversation, which a Module runs for one of its calls (a subagent), names its `parent`; it is read like any other but
 * never listed.
 */
export const RegistrySchema = z
  .strictObject({
    conversations: z
      .array(
        ConversationMetadataSchema.extend({
          nativeId: z.number().int().nonnegative(),
          origin: z.enum(['owner', 'pulse']).optional(),
          parent: SubmissionSchema.shape.conversationId.optional(),
          backgroundTaskId: z.string().min(1).optional(),
        }),
      )
      .min(1),
  })
  .superRefine((value, ctx) => {
    for (const key of ['conversationId', 'nativeId'] as const)
      if (new Set(value.conversations.map(item => item[key])).size !== value.conversations.length)
        ctx.addIssue({ code: 'custom', message: 'Duplicate conversation identity' });
  });
export type Entry = z.infer<typeof RegistrySchema>['conversations'][number];
export const Registry = defineDoc<{
  conversations: {
    conversationId: string;
    nativeId: number;
    title: string;
    createdAt: string;
    updatedAt: string;
    archived: boolean;
    project?: { cwd: string; branch: string | null } | null;
    origin?: 'owner' | 'pulse';
    parent?: string;
    backgroundTaskId?: string;
  }[];
}>({
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
  kind: 'wivyn.conversations',
  version: 1,
  scope: 'session',
  initial: () => ({ conversations: [] }),
});

/** The conversation the owner last selected; a window opens on it. */
export const Selection = defineDoc<{ conversationId: string | null }>({
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
  kind: 'wivyn.selection',
  version: 1,
  scope: 'session',
  initial: () => ({ conversationId: null }),
});

export function newEntry(conversationId: string, at: number) {
  const now = new Date(at).toISOString();
  return {
    conversationId,
    title: DEFAULT_TITLE,
    createdAt: now,
    updatedAt: now,
    archived: false,
    project: null,
  };
}
