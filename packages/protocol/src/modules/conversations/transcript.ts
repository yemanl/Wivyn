import { z } from 'zod';

/**
 * Transcript v2 (WIVYN-36): the core's ordered projection of a conversation's the database. Every item is
 * either committed or, with `live: true`, the in-flight generation that the next read may replace.
 */
export const TRANSCRIPT_LIMITS = {
  /** Items per page when the caller does not ask; a page never exceeds `maxPage`. */
  page: 100,
  maxPage: 200,
  /** Characters of one text field (message, reasoning, tool output) and of any string inside JSON values. */
  text: 65_536,
} as const;

/** Non-image file or directory paths explicitly attached to an owner message. */
export const FILE_ATTACHMENT_LIMITS = { count: 10, path: 4_096 } as const;
export const AttachmentPathSchema = z.string().trim().min(1).max(FILE_ATTACHMENT_LIMITS.path).refine(value => !/[\x00-\x1f]/.test(value));
export type AttachmentPath = z.infer<typeof AttachmentPathSchema>;

const RequestIdSchema = z.uuid();
/** Position of an item in the whole projection; stable for committed items, so it doubles as the page cursor. */
const SeqSchema = z.number().int().nonnegative();
const base = { seq: SeqSchema, requestId: RequestIdSchema.nullable(), live: z.boolean() };
const TextSchema = z.string().max(TRANSCRIPT_LIMITS.text);

/** How the app should render a tool's output; decided by the core, never by the renderer. */
export const ToolContentTypeSchema = z.enum(['terminal', 'diff', 'file', 'search', 'text', 'json']);
export type ToolContentType = z.infer<typeof ToolContentTypeSchema>;

/** Non-owner origin of a transcript message item (e.g. a background task completion report). */
export const MessageSourceSchema = z.strictObject({
  kind: z.literal('backgroundTask'),
  taskId: z.string().min(1).max(128),
  status: z.enum(['finished', 'failed']),
});
export type MessageSource = z.infer<typeof MessageSourceSchema>;

/** Durable non-owner provenance of an admitted input; owner inputs omit this field on the wire. */
export const InputProvenanceSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('backgroundTask'),
    taskId: z.string().min(1).max(128),
    status: z.enum(['finished', 'failed']),
  }),
  z.strictObject({
    kind: z.literal('routine'),
    automationId: z.string().min(1).max(128),
    runId: z.string().min(1).max(128),
    name: z.string().min(1).max(100),
  }),
  z.strictObject({
    kind: z.literal('pulse'),
  }),
]);
export type InputProvenance = z.infer<typeof InputProvenanceSchema>;

/** Answer stage for committed Wivyn reply items; omitted on owner messages, live partials, and tool narration. */
export const AnswerStageSchema = z.enum(['candidate', 'final']);
export type AnswerStage = z.infer<typeof AnswerStageSchema>;

export const TranscriptItemSchema = z.discriminatedUnion('type', [
  /**
   * `role` stays `'owner' | 'wivyn'` for wire compatibility with clients that decode `role` strictly; clients must
   * inspect `provenance` (and legacy `source` for background task reports) to distinguish non-owner inputs from owner
   * messages, and `answer` to distinguish candidate from final replies.
   * `images`: how many images an owner's message showed the model; `imagePaths`: local cached files for thumbnails;
   * `files`: paths explicitly attached with it.
   */
  z.strictObject({
    ...base,
    type: z.literal('message'),
    role: z.enum(['owner', 'wivyn']),
    text: TextSchema,
    images: z.number().int().positive().optional(),
    imagePaths: z.array(AttachmentPathSchema).min(1).max(4).optional(),
    files: z.array(AttachmentPathSchema).min(1).max(FILE_ATTACHMENT_LIMITS.count).optional(),
    source: MessageSourceSchema.optional(),
    provenance: InputProvenanceSchema.optional(),
    answer: AnswerStageSchema.optional(),
  }),
  z.strictObject({ ...base, type: z.literal('reasoning'), text: TextSchema }),
  z.strictObject({
    ...base, type: z.literal('tool'), callId: z.string().min(1).max(256), name: z.string().min(1).max(256),
    arguments: z.json(), status: z.enum(['pending', 'running', 'done', 'error']),
    output: TextSchema, truncated: z.boolean(), details: z.json().nullable(), contentType: ToolContentTypeSchema,
  }),
  z.strictObject({ ...base, type: z.literal('error'), code: z.literal('provider_failed') }),
  /** Text the runtime had committed before the owner stopped the turn. */
  z.strictObject({ ...base, type: z.literal('partial'), text: TextSchema }),
]);
export type TranscriptItem = z.infer<typeof TranscriptItemSchema>;

/** The admission ledger: one entry per request, in order, with its settled state. Content lives in `items`. */
export const TurnSchema = z.strictObject({
  requestId: RequestIdSchema,
  message: z.string(),
  images: z.number().int().positive().optional(),
  files: z.array(AttachmentPathSchema).min(1).max(FILE_ATTACHMENT_LIMITS.count).optional(),
  createdAt: z.iso.datetime().optional(),
  status: z.enum(['pending', 'answered', 'failed', 'cancelled']),
  placed: z.boolean().optional(),
  source: MessageSourceSchema.optional(),
  provenance: InputProvenanceSchema.optional(),
});
export type Turn = z.infer<typeof TurnSchema>;

/** Which slice of items to read: the newest `limit` items, or those just before the `before` cursor. */
export const TranscriptPageSchema = z.strictObject({
  before: SeqSchema.optional(),
  limit: z.number().int().min(0).max(TRANSCRIPT_LIMITS.maxPage).optional(),
});
export type TranscriptPage = z.infer<typeof TranscriptPageSchema>;

export const PageInfoSchema = z.strictObject({
  /** Cursor for the next older page, or null when this page reaches the first item. */
  before: SeqSchema.nullable(),
});
