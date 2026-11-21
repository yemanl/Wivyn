import { z } from 'zod';
import { defineContract } from '../wire/contract.js';
import { ConversationIdSchema, ConversationTitleSchema } from './conversations/schemas.js';
import { ChangesetIdSchema, ChangesetSummarySchema, ExplorationBudgetSchema, MindCursorSchema, MindIdSchema, OpViewSchema, RejectedOpViewSchema, VisibilityEventSchema } from './mind.js';

const PresenceSchema = z.strictObject({ text: z.string().max(2_000).nullable(),composedAt:z.iso.datetime().nullable() });
/** One of her own explorations: a conversation she opened herself, kept out of the owner's list. `live` while it runs. */
const ExplorationSchema = z.strictObject({ conversationId: ConversationIdSchema, title: ConversationTitleSchema, at: z.iso.datetime(), live: z.boolean(), status: z.enum(['live', 'incomplete', 'done']) });
export const ReminderStatusSchema = z.enum(['pending', 'fired', 'dismissed', 'cancelled']);
export const ReminderSchema = z.strictObject({
  id: MindIdSchema,
  title: z.string().min(1).max(200),
  body: z.string().max(1_000),
  dueAt: z.iso.datetime(),
  conversationId: ConversationIdSchema.nullable(),
  status: ReminderStatusSchema,
  respectQuietHours: z.boolean(),
  createdAt: z.iso.datetime(),
  firedAt: z.iso.datetime().nullable(),
});
export const QuietHoursSchema = z.strictObject({
  enabled: z.boolean(),
  startMinute: z.number().int().min(0).max(1439),
  endMinute: z.number().int().min(0).max(1439),
});
export type ReminderStatus = z.infer<typeof ReminderStatusSchema>;
export type Reminder = z.infer<typeof ReminderSchema>;
export type QuietHours = z.infer<typeof QuietHoursSchema>;
export const pulse = defineContract({
  name: 'pulse',
  methods: {
    presence: { input: z.strictObject({}), output: PresenceSchema },
    presenceShown:{input:z.strictObject({composedAt:z.iso.datetime()}),output:z.null()},
    changesets: {
      input: z.strictObject({ cursor: MindCursorSchema.optional() }),
      output: z.strictObject({ changesets: z.array(ChangesetSummarySchema).max(100), next: MindCursorSchema.nullable() }),
    },
    changeset: {
      input: z.strictObject({ id: MindIdSchema,opsCursor:MindCursorSchema.optional(),rejectedCursor:MindCursorSchema.optional() }),
      output: ChangesetSummarySchema.extend({ nextOps:MindCursorSchema.nullable(),nextRejected:MindCursorSchema.nullable(),ops: z.array(OpViewSchema).max(100), rejected: z.array(RejectedOpViewSchema).max(100) }),
    },
    revert: { input: z.strictObject({ id: MindIdSchema }), output: ChangesetIdSchema.extend({ nextSkipped:MindCursorSchema.nullable(),skipped: z.array(RejectedOpViewSchema).max(100) }) },
    sleep: {
      input: z.strictObject({}),
      output: z.strictObject({ sleepId: MindIdSchema, status: z.enum(['started', 'already_sleeping']) }),
    },
    explore: {
      input: z.strictObject({ conversationId: ConversationIdSchema }),
      output: z.strictObject({ jobId: MindIdSchema, status: z.enum(['started', 'already_exploring']) }),
    },
    status: {
      input: z.strictObject({cursor:MindCursorSchema.optional()}),
      output: z.strictObject({ nextEvents:MindCursorSchema.nullable(),state: z.enum(['awake', 'sleeping', 'exploring']), lastSleepAt: z.iso.datetime().nullable(), events: z.array(VisibilityEventSchema).max(100) }),
    },
    explorations: {
      input: z.strictObject({ cursor: MindCursorSchema.optional() }),
      output: z.strictObject({ explorations: z.array(ExplorationSchema).max(100), next: MindCursorSchema.nullable() }),
    },
    settings: { input: z.strictObject({ budget: ExplorationBudgetSchema.optional() }), output: z.strictObject({ budget: ExplorationBudgetSchema }) },
    reminders: {
      input: z.strictObject({ includeClosed: z.boolean().optional() }),
      output: z.strictObject({ reminders: z.array(ReminderSchema).max(200) }),
    },
    reminderCreate: {
      input: z.strictObject({
        title: z.string().min(1).max(200),
        body: z.string().max(1_000).optional(),
        dueAt: z.iso.datetime(),
        conversationId: ConversationIdSchema.nullable().optional(),
        respectQuietHours: z.boolean().optional(),
      }),
      output: ReminderSchema,
    },
    reminderCancel: {
      input: z.strictObject({ id: MindIdSchema }),
      output: z.strictObject({ cancelled: z.boolean() }),
    },
    reminderDismiss: {
      input: z.strictObject({ id: MindIdSchema }),
      output: z.strictObject({ dismissed: z.boolean() }),
    },
    quietHours: {
      input: z.strictObject({ settings: QuietHoursSchema.optional() }),
      output: QuietHoursSchema,
    },
  },
  events: { changed: z.strictObject({}), presence: PresenceSchema, reminder: ReminderSchema },
});
