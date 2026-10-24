export * from './settings.js';
import { ComposerRequestSchema, ComposerReplySchema } from './composer.js';
import { SettingsRequestSchema, SettingsReplySchema } from './settings.js';
import { RunNowCompareRequestSchema, RunNowCompareReplySchema } from './run-now-requests.js';
import { OccurrenceGetRequestSchema, OccurrenceGetReplySchema } from './occurrence-get.js';
import { TaskAdmissionCompareRequestSchema, TaskAdmissionCompareReplySchema } from './task-confirmations.js';
export * from './task-confirmations.js';
import { RoutineFilteredRequestSchema, RoutineFilteredReplySchema } from './routine-filter.js';
import { InboxFilteredRequestSchema, InboxFilteredReplySchema } from './inbox-filter.js';
export * from './skill-inspection.js';
import { SkillInstructionsRequestSchema, SkillInstructionsReplySchema } from './skill-inspection.js';
export * from './conversation-pins.js';
import { ConversationPinsRequestSchema, ConversationPinsReplySchema } from './conversation-pins.js';
export * from './turn-cancel.js';
import { TurnCancelRequestSchema, TurnCancelReplySchema } from './turn-cancel.js';
export * from './ask.js';
export * from './open-link.js';
import { AskAnswerRequestSchema, AskAnswerReplySchema } from './ask.js';
export * from './web.js';
export * from './mcp.js';
export * from './tasks.js';
export * from './execution.js';
import { ProactiveRequestSchema, ProactiveReplySchema } from './proactive.js';
import type { ProactiveClient } from './proactive.js';
import { ExecutionRequestSchema, ExecutionReplySchema } from './execution.js';
import type { ExecutionBridge } from './execution.js';
export * from './actions.js';
export * from './skills.js';
export * from './activity.js';
export * from './capabilities.js';
import { CapabilityRequestSchema, CapabilityReplySchema } from './capabilities.js';
import type { CapabilityBridge } from './capabilities.js';
export * from './memory.js';
import { MemoryRequestSchema, MemoryReplySchema, AutomaticMemoryRequestSchema, AutomaticMemoryReplySchema } from './memory.js';
import type { MemoryWritePort, AutomaticMemoryPort } from './memory.js';
import { z } from 'zod';
import { TurnSchema, TranscriptItemSchema, TranscriptPageSchema, PageInfoSchema, TRANSCRIPT_LIMITS, type TranscriptPage } from './transcript.js';
export * from './transcript.js';

export const ENGINE_URL = 'http://127.0.0.1:4318';
export const MAX_BODY_BYTES = 16_384;

export const SubmissionSchema = z.strictObject({
  schemaVersion: z.literal(1),
  requestId: z.uuid().brand<'RequestId'>(),
  conversationId: z.uuid().brand<'ConversationId'>(),
  message: z.string().trim().min(1).max(4_000),
});
export type Submission = z.infer<typeof SubmissionSchema>;

export const HealthSchema = z.strictObject({
  schemaVersion: z.literal(1),
  service: z.literal('wivyn-engine'),
  status: z.literal('ok'),
  runtime: z.literal('pi-durable'),
  agent: z.enum(['ready', 'not_configured', 'misconfigured', 'unavailable']),
});
export type Health = z.infer<typeof HealthSchema>;

export const AgentReadinessSchema = HealthSchema.shape.agent;
export type AgentReadiness = z.infer<typeof AgentReadinessSchema>;
export const AdmissionSchema = z.strictObject({
  schemaVersion: z.literal(1),
  conversationId: SubmissionSchema.shape.conversationId,
  requestId: SubmissionSchema.shape.requestId,
  durable: z.literal(true),
});
/** Transcript v2: the full turn ledger plus one page of the ordered transcript items. */
export const SnapshotSchema = z.strictObject({
  schemaVersion: z.literal(2),
  conversationId: SubmissionSchema.shape.conversationId,
  turns: z.array(TurnSchema),
  items: z.array(TranscriptItemSchema).max(TRANSCRIPT_LIMITS.maxPage),
  page: PageInfoSchema,
  progress: z.strictObject({
    durable: z.literal(false),
    observedAt: z.iso.datetime(),
    agent: AgentReadinessSchema,
    state: z.enum(['idle', 'working', 'awaiting_configuration', 'unavailable']),
  }),
});
export type Snapshot = z.infer<typeof SnapshotSchema>;

export type ConnectionState =
  | { kind: 'checking' }
  | { kind: 'connected'; health: Health }
  | { kind: 'disconnected'; reason: string };

// Private desktop transport: no runtime objects or arbitrary channel names.
const LegacyDesktopRequestSchema = z.discriminatedUnion('operation', [
  z.strictObject({ schemaVersion: z.literal(1), id: z.uuid(), operation: z.literal('health') }),
  z.strictObject({ schemaVersion: z.literal(1), id: z.uuid(), operation: z.literal('submit'), input: SubmissionSchema }),
  z.strictObject({ schemaVersion: z.literal(1), id: z.uuid(), operation: z.literal('close') }),
]);
export const ConversationIdSchema = SubmissionSchema.shape.conversationId;
export const ConversationTitleSchema = z.string().trim().min(1).max(100);
export const ConversationProjectSchema = z.strictObject({ cwd: z.string().min(1).max(4096).regex(/^(?:\/|[A-Za-z]:[\\/])/).refine(value => !/[\x00-\x1f]/.test(value)), branch: z.string().min(1).max(1024).nullable() });
export const ConversationMetadataSchema = z.strictObject({
  conversationId: ConversationIdSchema, title: ConversationTitleSchema,
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(), archived: z.boolean(),
  project: ConversationProjectSchema.nullable().default(null),
});
export const ConversationListSchema = z.strictObject({ schemaVersion: z.literal(2), conversations: z.array(ConversationMetadataSchema) });
export const DesktopSelectionSchema = z.strictObject({ schemaVersion: z.literal(1), conversationId: ConversationIdSchema });
export const DesktopConversationListSchema = ConversationListSchema.extend({ selectedConversationId: ConversationIdSchema.nullable(), selectionWarning: z.literal('selection_unavailable').nullable() });
export type ConversationMetadata = z.infer<typeof ConversationMetadataSchema>;
export const ConversationUpdateSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('rename'), conversationId: ConversationIdSchema, title: ConversationTitleSchema }),
  z.strictObject({ action: z.literal('archive'), conversationId: ConversationIdSchema, archived: z.boolean() }),
  z.strictObject({ action: z.literal('project'), conversationId: ConversationIdSchema, cwd: ConversationProjectSchema.shape.cwd.nullable() }),
]);
export type ConversationUpdate = z.infer<typeof ConversationUpdateSchema>;
export const DesktopRequestSchema = z.union([ComposerRequestSchema, SettingsRequestSchema, RunNowCompareRequestSchema, OccurrenceGetRequestSchema, TaskAdmissionCompareRequestSchema, RoutineFilteredRequestSchema, InboxFilteredRequestSchema, SkillInstructionsRequestSchema, ConversationPinsRequestSchema, TurnCancelRequestSchema, AskAnswerRequestSchema, ProactiveRequestSchema, ExecutionRequestSchema, CapabilityRequestSchema, AutomaticMemoryRequestSchema, MemoryRequestSchema, LegacyDesktopRequestSchema, z.discriminatedUnion('operation', [
  z.strictObject({ schemaVersion: z.literal(2), id: z.uuid(), operation: z.literal('list') }),
  z.strictObject({ schemaVersion: z.literal(2), id: z.uuid(), operation: z.literal('create'), conversationId: ConversationIdSchema }),
  z.strictObject({ schemaVersion: z.literal(2), id: z.uuid(), operation: z.literal('update'), input: ConversationUpdateSchema }),
  z.strictObject({ schemaVersion: z.literal(2), id: z.uuid(), operation: z.literal('snapshot'), conversationId: ConversationIdSchema, page: TranscriptPageSchema.optional() }),
])]);
export type DesktopRequest = z.infer<typeof DesktopRequestSchema>;
const LegacyDesktopReplySchema = z.discriminatedUnion('kind', [
  z.strictObject({ schemaVersion: z.literal(1), id: z.uuid(), kind: z.literal('health'), value: HealthSchema }),
  z.strictObject({ schemaVersion: z.literal(1), id: z.uuid(), kind: z.literal('submit'), value: AdmissionSchema }),
  z.strictObject({ schemaVersion: z.literal(1), id: z.uuid(), kind: z.literal('close') }),
  z.strictObject({ schemaVersion: z.literal(1), id: z.uuid(), kind: z.literal('error'), code: z.enum(['invalid_submission', 'unknown_conversation', 'conversation_archived', 'request_id_conflict', 'agent_not_configured', 'runtime_unavailable']) }),
]);
export const DesktopReplySchema = z.union([ComposerReplySchema, SettingsReplySchema, RunNowCompareReplySchema, OccurrenceGetReplySchema, TaskAdmissionCompareReplySchema, RoutineFilteredReplySchema, InboxFilteredReplySchema, SkillInstructionsReplySchema, ConversationPinsReplySchema, TurnCancelReplySchema, AskAnswerReplySchema, ProactiveReplySchema, ExecutionReplySchema, CapabilityReplySchema, AutomaticMemoryReplySchema, MemoryReplySchema, LegacyDesktopReplySchema, z.discriminatedUnion('kind', [
  z.strictObject({ schemaVersion: z.literal(2), id: z.uuid(), kind: z.literal('list'), value: ConversationListSchema }),
  z.strictObject({ schemaVersion: z.literal(2), id: z.uuid(), kind: z.literal('create'), value: ConversationMetadataSchema }),
  z.strictObject({ schemaVersion: z.literal(2), id: z.uuid(), kind: z.literal('update'), value: ConversationMetadataSchema }),
  z.strictObject({ schemaVersion: z.literal(2), id: z.uuid(), kind: z.literal('snapshot'), value: SnapshotSchema }),
])]);
export type DesktopReply = z.infer<typeof DesktopReplySchema>;
export const DesktopConversationSchema = z.strictObject({ snapshot: SnapshotSchema, pending: SubmissionSchema.nullable() });
export const DesktopSubmitResultSchema = z.union([AdmissionSchema, z.strictObject({
  schemaVersion: z.literal(1), code: z.literal('pending_journal_full'), admission: z.literal('not_attempted'), persisted: z.literal(false),
})]);
export interface DesktopBridge {
  composer: import('./composer.js').ComposerBridge;
  chooseConversationProject?(conversationId: string): Promise<ConversationMetadata | null>;
  settings: import('./settings.js').SettingsBridge;
  pins: import('./conversation-pins.js').ConversationPinsPort;
  desktopStatus(): Promise<import('./desktop-host.js').DesktopPlatform>;
  proactive: ProactiveClient;
  capabilities: CapabilityBridge;
  execution: ExecutionBridge;
  automaticMemory: AutomaticMemoryPort;
  memory: MemoryWritePort;
  getHealth(): Promise<Health>;
  listConversations(): Promise<z.infer<typeof DesktopConversationListSchema>>;
  selectConversation(conversationId: string): Promise<void>;
  createConversation(conversationId: string): Promise<ConversationMetadata>;
  updateConversation(input: ConversationUpdate): Promise<ConversationMetadata>;
  chooseConversationProject(conversationId: string): Promise<ConversationMetadata | null>;
  getConversation(conversationId: string, page?: TranscriptPage): Promise<z.infer<typeof DesktopConversationSchema>>;
  submitMessage(input: Submission): Promise<z.infer<typeof DesktopSubmitResultSchema>>;
  cancelTurn(input: import('./turn-cancel.js').TurnCancelInput): Promise<import('./turn-cancel.js').TurnCancelOutcome>;
  answerAsk(input: import('./ask.js').AskAnswerInput): Promise<{ callId: string; answer: string }>;
  /** Opens a link from Wivyn's answer outside the window; rejects with an `OpenLinkReply` code. */
  openLink(target: string): Promise<void>;
}

export const PendingJournalSchema = z.strictObject({ schemaVersion: z.literal(2), submissions: z.array(SubmissionSchema).max(64) }).superRefine((value, ctx) => {
  if (new Set(value.submissions.map(input => input.conversationId)).size !== value.submissions.length) ctx.addIssue({ code: 'custom', message: 'Duplicate pending conversation' });
});

export * from './composer.js';
export * from './routines.js';
export * from './task-lifecycle.js';
export * from './inbox.js';
export * from './proactive.js';

export * from './desktop-host.js';

export * from './inbox-filter.js';

export * from './routine-filter.js';

export * from './occurrence-get.js';

export * from './run-now-requests.js';
