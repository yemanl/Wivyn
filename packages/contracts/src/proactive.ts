import { z } from 'zod';
import { CapabilitySelectionSchema, RoutineControlSchema, RoutineDecisionSchema, RoutineDefinitionSchema, RoutineProposalLookupSchema, RoutineProposalSummarySchema, RoutineProposalViewSchema, RoutineProposalSchema, RoutineSchema, OccurrenceSchema } from './routines.js';
import { PageInputSchema, TaskPageInputSchema, TaskAdmissionSchema, TaskArchiveSchema, TaskAttentionSchema, TaskSummarySchema, TaskLifecycleSchema, TaskResultSchema, ResultReferenceSchema, ProactiveErrorSchema, pageSchema } from './task-lifecycle.js';
import { InboxDecisionSchema, InboxItemSchema, ResidentSettingsSchema } from './inbox.js';
import { TaskBindingSchema } from './tasks.js';
import type { Routine, RoutineProposal, RoutineProposalSummary, RoutineProposalView, Occurrence } from './routines.js';
import type { TaskLifecycle, TaskSummary, TaskResult, PublicPage } from './task-lifecycle.js';
import type { InboxItem, ResidentSettings } from './inbox.js';

export const MAX_PROACTIVE_REQUEST_BYTES = 64_000;
export const MAX_PROACTIVE_REPLY_BYTES = 4_000_000;
const empty = z.strictObject({});
const resultId = z.strictObject({ resultId: z.uuid() });
const envelope = { schemaVersion: z.literal(7), id: z.uuid() };
// New protocol only: D must explicitly register these with the private transport.
export const ProactiveRequestSchema = z.discriminatedUnion('operation', [
  z.strictObject({ ...envelope, operation: z.literal('routine_capabilities'), input: empty }),
  z.strictObject({ ...envelope, operation: z.literal('routine_propose'), input: RoutineDefinitionSchema.extend({ proposalId: z.uuid(), routineId: z.uuid(), expectedRevision: z.number().int().min(0).safe() }) }),
  z.strictObject({ ...envelope, operation: z.literal('routine_proposal_get'), input: RoutineProposalLookupSchema }),
  z.strictObject({ ...envelope, operation: z.literal('routine_proposal_page'), input: PageInputSchema }),
  z.strictObject({ ...envelope, operation: z.literal('routine_confirm'), input: RoutineDecisionSchema }),
  z.strictObject({ ...envelope, operation: z.literal('routine_pause'), input: RoutineControlSchema }),
  z.strictObject({ ...envelope, operation: z.literal('routine_resume'), input: RoutineControlSchema }),
  z.strictObject({ ...envelope, operation: z.literal('routine_end'), input: RoutineControlSchema }),
  z.strictObject({ ...envelope, operation: z.literal('routine_run_now'), input: RoutineControlSchema }),
  z.strictObject({ ...envelope, operation: z.literal('routine_get'), input: z.strictObject({ routineId: z.uuid() }) }),
  z.strictObject({ ...envelope, operation: z.literal('routine_page'), input: PageInputSchema }),
  z.strictObject({ ...envelope, operation: z.literal('occurrence_page'), input: PageInputSchema.extend({ routineId: z.uuid() }) }),
  z.strictObject({ ...envelope, operation: z.literal('task_admit'), input: TaskAdmissionSchema.extend({ capabilities: z.array(CapabilitySelectionSchema).max(64) }) }),
  z.strictObject({ ...envelope, operation: z.literal('task_page'), input: TaskPageInputSchema }),
  z.strictObject({ ...envelope, operation: z.literal('task_detail'), input: TaskBindingSchema }),
  z.strictObject({ ...envelope, operation: z.literal('task_archive'), input: TaskArchiveSchema }),
  z.strictObject({ ...envelope, operation: z.literal('task_close_attention'), input: TaskAttentionSchema }),
  z.strictObject({ ...envelope, operation: z.literal('result_get'), input: resultId }),
  z.strictObject({ ...envelope, operation: z.literal('result_reference'), input: ResultReferenceSchema }),
  z.strictObject({ ...envelope, operation: z.literal('inbox_get'), input: z.strictObject({ itemId: z.uuid(), conversationId: z.uuid().optional() }) }),
  z.strictObject({ ...envelope, operation: z.literal('inbox_page'), input: PageInputSchema.extend({ hidden: z.boolean().default(false) }) }),
  z.strictObject({ ...envelope, operation: z.literal('inbox_decide'), input: InboxDecisionSchema }),
  z.strictObject({ ...envelope, operation: z.literal('resident_get'), input: empty }),
  z.strictObject({ ...envelope, operation: z.literal('resident_set'), input: ResidentSettingsSchema }),
]);
export const ProactiveReplySchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...envelope, kind: z.literal('routine_capabilities'), value: z.array(CapabilitySelectionSchema).max(64) }),
  z.strictObject({ ...envelope, kind: z.literal('proposal'), value: RoutineProposalSchema }),
  z.strictObject({ ...envelope, kind: z.literal('proposal_view'), value: RoutineProposalViewSchema }),
  z.strictObject({ ...envelope, kind: z.literal('proposals'), value: pageSchema(RoutineProposalSummarySchema) }),
  z.strictObject({ ...envelope, kind: z.literal('routine'), value: RoutineSchema }),
  z.strictObject({ ...envelope, kind: z.literal('occurrence'), value: OccurrenceSchema }),
  z.strictObject({ ...envelope, kind: z.literal('routines'), value: pageSchema(RoutineSchema) }),
  z.strictObject({ ...envelope, kind: z.literal('occurrences'), value: pageSchema(OccurrenceSchema) }),
  z.strictObject({ ...envelope, kind: z.literal('task_summary'), value: TaskSummarySchema }),
  z.strictObject({ ...envelope, kind: z.literal('task'), value: TaskLifecycleSchema }),
  z.strictObject({ ...envelope, kind: z.literal('tasks'), value: pageSchema(TaskSummarySchema) }),
  z.strictObject({ ...envelope, kind: z.literal('result'), value: TaskResultSchema }),
  z.strictObject({ ...envelope, kind: z.literal('reference'), value: ResultReferenceSchema }),
  z.strictObject({ ...envelope, kind: z.literal('inbox'), value: pageSchema(InboxItemSchema) }),
  z.strictObject({ ...envelope, kind: z.literal('inbox_item'), value: InboxItemSchema }),
  z.strictObject({ ...envelope, kind: z.literal('resident'), value: ResidentSettingsSchema }),
  z.strictObject({ ...envelope, kind: z.literal('error'), code: ProactiveErrorSchema }),
]);
export type ProactiveRequest = z.infer<typeof ProactiveRequestSchema>;
export type ProactiveReply = z.infer<typeof ProactiveReplySchema>;
/** Narrow allowlisted client: no raw IPC, native types, policy IDs or generic execute. */
export interface ProactiveClient {
  runNowRequests?: import('./run-now-requests.js').RunNowCustodyClient;
  /** Receiver-side retirement of a legacy v7 Run now reply, after retaining its ACK. */
  legacyAck?(input: import('./run-now-requests.js').RunNowInput & { occurrenceId: string }): Promise<void>;
  occurrence?(input: import('./occurrence-get.js').OccurrenceGetInput): Promise<import('./occurrence-get.js').OccurrenceGetValue>;
  /** Optional for legacy private clients; production Desktop always supplies custody. */
  confirmations?: import('./task-confirmations.js').TaskConfirmationClient;
  capabilities(): Promise<z.infer<typeof CapabilitySelectionSchema>[]>;
  propose(input: Extract<ProactiveRequest, { operation: 'routine_propose' }>['input']): Promise<RoutineProposal>;
  proposal(input: z.infer<typeof RoutineProposalLookupSchema>): Promise<RoutineProposalView>;
  pendingProposals(input: z.input<typeof PageInputSchema>): Promise<PublicPage<RoutineProposalSummary>>;
  confirm(input: z.infer<typeof RoutineDecisionSchema>): Promise<Routine>;
  pause(input: z.infer<typeof RoutineControlSchema>): Promise<Routine>;
  resume(input: z.infer<typeof RoutineControlSchema>): Promise<Routine>;
  end(input: z.infer<typeof RoutineControlSchema>): Promise<Routine>;
  runNow(input: z.infer<typeof RoutineControlSchema>): Promise<Occurrence>;
  routine(input: { routineId: string }): Promise<Routine>;
  routinesFiltered(input: import('./routine-filter.js').RoutineFilteredInput): Promise<PublicPage<Routine>>;
  routines(input: z.input<typeof PageInputSchema>): Promise<PublicPage<Routine>>;
  occurrences(input: Extract<ProactiveRequest, { operation: 'occurrence_page' }>['input']): Promise<PublicPage<Occurrence>>;
  admit(input: Extract<ProactiveRequest, { operation: 'task_admit' }>['input']): Promise<TaskSummary>;
  tasks(input: z.input<typeof TaskPageInputSchema>): Promise<PublicPage<TaskSummary>>;
  task(input: z.infer<typeof TaskBindingSchema>): Promise<TaskLifecycle>;
  archive(input: z.infer<typeof TaskArchiveSchema>): Promise<TaskSummary>;
  closeAttention(input: z.infer<typeof TaskAttentionSchema>): Promise<TaskSummary>;
  result(input: z.infer<typeof resultId>): Promise<TaskResult>;
  reference(input: z.infer<typeof ResultReferenceSchema>): Promise<z.infer<typeof ResultReferenceSchema>>;
  inboxFiltered(input: import('./inbox-filter.js').InboxFilteredInput): Promise<PublicPage<InboxItem>>;
  inbox(input: Extract<ProactiveRequest, { operation: 'inbox_page' }>['input']): Promise<PublicPage<InboxItem>>;
  inboxItem(input: { itemId: string; conversationId?: string }): Promise<InboxItem>;
  decideInbox(input: z.infer<typeof InboxDecisionSchema>): Promise<InboxItem>;
  resident(): Promise<ResidentSettings>;
  setResident(input: z.infer<typeof ResidentSettingsSchema>): Promise<ResidentSettings>;
}

/** The same correlation table is used at both private transport boundaries. */
export const PROACTIVE_REPLY_KINDS = {
  routine_capabilities: 'routine_capabilities', routine_propose: 'proposal', routine_proposal_get: 'proposal_view', routine_proposal_page: 'proposals',
  routine_confirm: 'routine', routine_pause: 'routine', routine_resume: 'routine', routine_end: 'routine',
  routine_run_now: 'occurrence', routine_get: 'routine', routine_page: 'routines', occurrence_page: 'occurrences',
  task_admit: 'task_summary', task_page: 'tasks', task_detail: 'task', task_archive: 'task_summary',
  task_close_attention: 'task_summary', result_get: 'result', result_reference: 'reference',
  inbox_get: 'inbox_item', inbox_page: 'inbox', inbox_decide: 'inbox_item', resident_get: 'resident', resident_set: 'resident',
} as const satisfies Record<ProactiveRequest['operation'], ProactiveReply['kind']>;
