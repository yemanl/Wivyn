import type { AgentChange, ConversationId, Harness, TaskId, Tx } from '@earendil-works/pi-durable';
import type { ExecutionBudget, InboxItem, Occurrence, PublicPage, Routine, RoutineProposal, RoutineProposalSummary, RoutineProposalView, TaskCreate, TaskBinding, TaskPageInput, TaskSummary, TaskLifecycle, TaskResult, ResidentSettings } from '@wivyn/contracts';

/** Only Engine may resolve public capability selection IDs into these immutable identities. */
export type PermissionCeiling = { tools: readonly string[]; identities: readonly string[] };
export type OccurrenceAdmission = {
  input: TaskCreate; occurrence: Occurrence; ceiling: PermissionCeiling;
  budget: ExecutionBudget; payloadHash: string;
};
export type BudgetReservation = {
  taskId: string; nativeConversationId: ConversationId; nativeTaskId: TaskId;
  dispatchId: string; payloadHash: string; kind: 'model_request' | 'tool_call'; now: string;
};
export type BudgetReceipt = { dispatchId: string; ordinal: number; deadline: string };
export interface TaskAdmissionPort {
  /** Atomic immutable identity/index + active slot + native binding + privacy marker; never enables progress. */
  reserve(input: OccurrenceAdmission): Promise<TaskSummary>;
  /** Missing admission retries the SAME input. A changed hash/identity is conflict, never a new task. */
  reconcile(occurrenceId: string): Promise<TaskSummary | null>;
}
export interface DispatchBudgetPort {
  /** One durable charge per dispatchId; a new physical send/execution MUST use a fresh ID, including recovery. */
  reserve(input: BudgetReservation): Promise<BudgetReceipt>;
  /** Transaction-only denial/freeze + current ceiling intersection. No nested commit/network. */
  allowed(tx: Tx, nativeId: ConversationId, tool: string | null): Promise<PermissionCeiling | null>;
  /** Blocks new dispatch atomically; attention closure separately verifies every native child is terminal. */
  stop(taskId: string): Promise<void>;
}
export type DurableEvent = {
  eventId: string; sequence: number; conversationId: string; at: string;
  target: InboxItem['target']; taskId: string | null; routineId: string | null;
};
export interface DeliverySourcePort {
  /** Persisted append-only event journal. Cursor binds high-water + offset; read does not create state. */
  events(input: { source: 'routines' | 'tasks'; after: number; limit: number }): Promise<{ items: DurableEvent[]; through: number; more: boolean }>;
  task(taskId: string): Promise<TaskSummary | null>;
  result(resultId: string): Promise<TaskResult | null>;
}
export interface RoutineTaskPort extends TaskAdmissionPort {
  capacity(): Promise<{ free: number }>;
}
export interface RoutineProposalReadPort {
  /** Read-only original preview; expired/confirmed/superseded remain addressable. Null maps to not_found. */
  proposal(id: string): Promise<RoutineProposalView | null>;
  /** Pending/unexpired only; uses the same bounded high-water cursor contract as other pages. */
  pendingProposals(input: { cursor?: string | undefined; limit: number }): Promise<PublicPage<RoutineProposalSummary>>;
}
export interface TaskHistoryPort {
  page(input: TaskPageInput): Promise<PublicPage<TaskSummary>>;
  task(input: TaskBinding): Promise<TaskLifecycle | null>;
  result(resultId: string): Promise<TaskResult | null>;
}
export interface RoutineModule extends RoutineProposalReadPort {
  /** Explicit D wake call only; module must not start a timer in its factory. */
  reconcile(now: string): Promise<void>;
  routine(id: string): Promise<Routine | null>;
  occurrences(input: { routineId: string; cursor?: string; limit: number }): Promise<PublicPage<Occurrence>>;
}
export interface NotificationAdapter {
  /** Generic text only. Navigation ID is public; delivery never approves/executes a target. */
  notify(input: { itemId: string; title: 'Wivyn'; body: 'A task update is available.' }): Promise<'sent' | 'unavailable'>;
}
export interface ResidentAdapter {
  apply(settings: ResidentSettings): Promise<void>;
  /** One existing Engine; Quit seals admissions/wakes, joins MCP/Harness, then releases lock. */
  quit(): Promise<void>;
}
export interface InboxModule {
  reconcile(): Promise<void>;
  page(input: { hidden: boolean; cursor?: string; limit: number }): Promise<PublicPage<InboxItem>>;
  filteredPage(input: import('@wivyn/contracts').InboxFilteredInput): Promise<PublicPage<InboxItem>>;
  decide(input: { itemId: string; read: boolean; hidden: boolean }): Promise<InboxItem>;
}

/** Called INSIDE B admission commit, serializing owner pause/revision/revocation with admission. */
export interface OccurrenceAuthorityPort {
  verifyAndBind(tx: Tx, input: OccurrenceAdmission): Promise<void>;
}
export interface TaskPolicyPort {
  registered(tx: Tx, publicConversationId: string): Promise<boolean>;
  configuration(tx: Tx, origin: string, ceiling: PermissionCeiling): Promise<{ agent: AgentChange; ceiling: PermissionCeiling } | null>;
}
export type PrivateCoordinator = <T>(operation: () => Promise<T>) => Promise<T>;
export type TaskModulePorts = {
  harness: Harness; policy: TaskPolicyPort; authority: OccurrenceAuthorityPort; coordinate: PrivateCoordinator;
};
export type RoutineModulePorts = {
  harness: Harness; tasks: RoutineTaskPort; coordinate: PrivateCoordinator;
  /** Public IDs are mapped and validated here; no credentials/paths in a public proposal. */
  ceiling(tx: Tx, proposal: RoutineProposal): Promise<PermissionCeiling>;
};
export type InboxModulePorts = {
  harness: Harness; sources: DeliverySourcePort; notifications: NotificationAdapter;
  resident: ResidentAdapter; coordinate: PrivateCoordinator;
};
