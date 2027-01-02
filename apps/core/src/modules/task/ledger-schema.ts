import { createHash } from 'node:crypto';
import type {
  AgentStatus,
  SubagentIsolation,
  ThinkingLevel,
  WorktreeStatus,
} from '@wivyn/protocol';

const REPORT_REQUEST_NAMESPACE = Buffer.from('6b2f9e184c3d4f7a9a1e2c5b8d0f3a41', 'hex');

export const SUBAGENTS_V2_SCHEMA = `
CREATE TABLE IF NOT EXISTS subagents (
  id TEXT PRIMARY KEY,
  tree_id TEXT NOT NULL,
  owner_conversation_id TEXT NOT NULL,
  working_dir TEXT,
  promoted INTEGER NOT NULL DEFAULT 0 CHECK(promoted IN (0,1)),
  isolation TEXT NOT NULL DEFAULT 'shared' CHECK(isolation IN ('shared', 'worktree')),
  source_repo_dir TEXT,
  worktree_path TEXT,
  worktree_base_head TEXT,
  worktree_status TEXT CHECK(worktree_status IN ('active', 'retained', 'cleaned')),
  worktree_cloned_dirs_json TEXT,
  agent_path TEXT NOT NULL,
  parent_agent_path TEXT NOT NULL DEFAULT '/root',
  task_name TEXT NOT NULL,
  delegated_task TEXT NOT NULL,
  delegated_request_id TEXT NOT NULL,
  parent_request_id TEXT,
  outreach_origin TEXT NOT NULL DEFAULT 'unknown',
  child_conversation_id TEXT,
  child_native_id INTEGER,
  child_request_id TEXT NOT NULL,
  description TEXT NOT NULL,
  prompt TEXT NOT NULL,
  model_id TEXT,
  reasoning_effort TEXT,
  status TEXT NOT NULL CHECK(status IN ('pending_init', 'running', 'interrupted', 'completed', 'errored', 'shutdown')),
  last_idle_status TEXT CHECK(last_idle_status IN ('interrupted', 'completed', 'errored')),
  last_agent_message TEXT,
  result_summary TEXT,
  error TEXT,
  turn_count INTEGER NOT NULL DEFAULT 1,
  report_request_id TEXT NOT NULL UNIQUE,
  reported_at INTEGER,
  cleanup_pending INTEGER NOT NULL DEFAULT 0 CHECK(cleanup_pending IN (0, 1)),
  interrupt_pending INTEGER NOT NULL DEFAULT 0 CHECK(interrupt_pending IN (0, 1)),
  initialized INTEGER NOT NULL DEFAULT 0 CHECK(initialized IN (0, 1)),
  retired INTEGER NOT NULL DEFAULT 0 CHECK(retired IN (0, 1)),
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  ended_at INTEGER
);

CREATE TABLE IF NOT EXISTS subagent_mailbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id TEXT NOT NULL UNIQUE,
  tree_id TEXT NOT NULL,
  recipient_agent_id TEXT NOT NULL,
  recipient_path TEXT NOT NULL,
  sender_agent_id TEXT NOT NULL,
  sender_path TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('NEW_TASK', 'MESSAGE', 'FINAL_ANSWER')),
  body TEXT NOT NULL,
  trigger_turn INTEGER NOT NULL DEFAULT 0 CHECK(trigger_turn IN (0, 1)),
  wake_parent INTEGER NOT NULL DEFAULT 0 CHECK(wake_parent IN (0, 1)),
  subagent_turn_number INTEGER,
  origin_request_id TEXT,
  route_key TEXT,
  provenance_json TEXT NOT NULL,
  delivered_at INTEGER,
  submission_id TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS subagent_mailbox_batches (
  batch_id TEXT PRIMARY KEY,
  tree_id TEXT NOT NULL,
  recipient_agent_id TEXT NOT NULL,
  delivery_kind TEXT NOT NULL CHECK(delivery_kind IN ('parent_wake', 'passive_write', 'child_turn')),
  submission_id TEXT NOT NULL UNIQUE,
  message_ids_json TEXT NOT NULL,
  rendered_payload TEXT NOT NULL,
  report_meta_json TEXT,
  status TEXT NOT NULL CHECK(status IN ('pending', 'delivered', 'retired')),
  created_at INTEGER NOT NULL,
  delivered_at INTEGER
);

CREATE TABLE IF NOT EXISTS subagent_file_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tree_id TEXT NOT NULL,
  owner_conversation_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  agent_path TEXT NOT NULL,
  turn_number INTEGER NOT NULL,
  origin_request_id TEXT,
  file_path TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  parent_entry_id INTEGER,
  changed_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS subagent_reports (
  report_request_id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  owner_conversation_id TEXT NOT NULL,
  turn_number INTEGER NOT NULL,
  reported_at INTEGER
);

CREATE TABLE IF NOT EXISTS subagent_submissions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT NOT NULL,
  submission_id TEXT NOT NULL,
  parent_request_id TEXT,
  route_key TEXT,
  message TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('initial', 'follow_up')),
  status TEXT NOT NULL CHECK(status IN ('queued', 'submitting', 'active', 'completed', 'failed', 'aborted')),
  turn_number INTEGER,
  pi_submitted INTEGER NOT NULL DEFAULT 0 CHECK(pi_submitted IN (0, 1)),
  error TEXT,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  ended_at INTEGER,
  UNIQUE(agent_id, submission_id)
);

CREATE TABLE IF NOT EXISTS subagent_report_outbox (
  report_request_id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  owner_conversation_id TEXT NOT NULL,
  turn_number INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('completed', 'errored')),
  description TEXT NOT NULL,
  rendered_message TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  reported_at INTEGER,
  note TEXT
);
`;

export const SUBAGENTS_V2_INDEXES = `
CREATE UNIQUE INDEX IF NOT EXISTS subagents_unique_tree_path
  ON subagents(tree_id, agent_path) WHERE retired = 0;

CREATE INDEX IF NOT EXISTS subagents_by_owner
  ON subagents(owner_conversation_id, created_at DESC);

CREATE INDEX IF NOT EXISTS subagents_by_tree_status
  ON subagents(tree_id, retired, status);

CREATE INDEX IF NOT EXISTS subagents_by_child_native
  ON subagents(child_native_id) WHERE child_native_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS subagents_by_status_reported
  ON subagents(status, reported_at);

CREATE INDEX IF NOT EXISTS subagents_cleanup_pending
  ON subagents(cleanup_pending) WHERE cleanup_pending = 1;

CREATE INDEX IF NOT EXISTS subagent_mailbox_recipient_undelivered
  ON subagent_mailbox(tree_id, recipient_agent_id, delivered_at, seq ASC);

CREATE INDEX IF NOT EXISTS subagent_mailbox_wake_pending
  ON subagent_mailbox(wake_parent, delivered_at, seq ASC)
  WHERE wake_parent = 1 AND delivered_at IS NULL;

CREATE INDEX IF NOT EXISTS subagent_mailbox_batches_pending
  ON subagent_mailbox_batches(status, created_at ASC)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS subagent_mailbox_batches_recipient
  ON subagent_mailbox_batches(tree_id, recipient_agent_id, delivery_kind, status);

CREATE INDEX IF NOT EXISTS subagent_file_changes_by_request
  ON subagent_file_changes(owner_conversation_id, origin_request_id, id ASC);

CREATE INDEX IF NOT EXISTS subagent_reports_by_agent
  ON subagent_reports(agent_id);

CREATE INDEX IF NOT EXISTS subagent_submissions_by_agent_status
  ON subagent_submissions(agent_id, status, seq ASC);

CREATE INDEX IF NOT EXISTS subagent_outbox_pending
  ON subagent_report_outbox(reported_at) WHERE reported_at IS NULL;
`;

export type TaskBriefingOptions = {
  sinceMs?: number;
  afterId?: string;
  includeActive?: boolean;
  onlyActive?: boolean;
  order?: 'asc' | 'desc';
  limit?: number;
};

export type TaskOrigin = 'owner' | 'unknown' | `routine:${string}`;

export type SubagentLedgerStatus =
  | 'pending_init'
  | 'running'
  | 'interrupted'
  | 'completed'
  | 'errored'
  | 'shutdown';

export type IdleSubagentStatus = 'interrupted' | 'completed' | 'errored';
export type SubagentSubmissionKind = 'initial' | 'follow_up';
export type SubagentSubmissionStatus =
  | 'queued'
  | 'submitting'
  | 'active'
  | 'completed'
  | 'failed'
  | 'aborted';
export type MailboxMessageKind = 'NEW_TASK' | 'MESSAGE' | 'FINAL_ANSWER';
export type MailboxBatchDeliveryKind = 'parent_wake' | 'passive_write' | 'child_turn';
export type MailboxBatchStatus = 'pending' | 'delivered' | 'retired';

export type MailboxBatchContributor = {
  readonly messageId: string;
  readonly agentId: string;
  readonly agentPath: string;
  readonly kind: MailboxMessageKind;
  readonly status: 'finished' | 'failed';
  readonly turnNumber: number | null;
};

export type MailboxBatchReportMeta = {
  readonly taskId: string;
  readonly status: 'finished' | 'failed';
  readonly kind: 'subagent';
  readonly description: string;
  readonly contributors: readonly MailboxBatchContributor[];
};

export type MailboxBatchRecord = {
  readonly batchId: string;
  readonly treeId: string;
  readonly recipientAgentId: string;
  readonly deliveryKind: MailboxBatchDeliveryKind;
  readonly submissionId: string;
  readonly messageIds: readonly string[];
  readonly renderedPayload: string;
  readonly reportMeta: MailboxBatchReportMeta | null;
  readonly status: MailboxBatchStatus;
  readonly createdAt: number;
  readonly deliveredAt: number | null;
};

export type SubagentRecord = {
  workingDir: string | null;
  promoted: boolean;
  isolation: SubagentIsolation;
  sourceRepoDir: string | null;
  worktreePath: string | null;
  worktreeBaseHead: string | null;
  worktreeStatus: WorktreeStatus | null;
  worktreeClonedDirs: string[];
  id: string;
  treeId: string;
  ownerConversationId: string;
  agentPath: string;
  parentAgentPath: string;
  taskName: string;
  delegatedTask: string;
  delegatedRequestId: string;
  outreachOrigin: TaskOrigin;
  parentRequestId: string | null;
  childConversationId: string | null;
  childNativeId: number | null;
  childRequestId: string;
  description: string;
  prompt: string;
  modelId: string | null;
  reasoningEffort: ThinkingLevel | null;
  status: SubagentLedgerStatus;
  lastIdleStatus: IdleSubagentStatus | null;
  lastAgentMessage: string | null;
  resultSummary: string | null;
  error: string | null;
  turnCount: number;
  reportRequestId: string;
  reportedAt: number | null;
  cleanupPending: boolean;
  interruptPending: boolean;
  initialized: boolean;
  retired: boolean;
  createdAt: number;
  startedAt: number | null;
  endedAt: number | null;
};

export type MailboxMessageRecord = {
  seq: number;
  messageId: string;
  treeId: string;
  recipientAgentId: string;
  recipientPath: string;
  senderAgentId: string;
  senderPath: string;
  kind: MailboxMessageKind;
  body: string;
  triggerTurn: boolean;
  wakeParent: boolean;
  subagentTurnNumber: number | null;
  originRequestId: string | null;
  routeKey?: string | null | undefined;
  provenanceJson: string;
  deliveredAt: number | null;
  submissionId: string | null;
  createdAt: number;
};

export type SubagentFileChangeRecord = {
  id: number;
  treeId: string;
  ownerConversationId: string;
  agentId: string;
  agentPath: string;
  turnNumber: number;
  originRequestId: string | null;
  filePath: string;
  toolName: string;
  parentEntryId: number | null;
  changedAt: number;
};

export function delegationKey(agentId: string, submissionId: string) {
  return agentId + ':' + submissionId;
}

export type SubagentSubmissionRecord = {
  readonly routeKey: string | null;
  seq: number;
  agentId: string;
  submissionId: string;
  parentRequestId: string | null;
  message: string;
  kind: SubagentSubmissionKind;
  status: SubagentSubmissionStatus;
  turnNumber: number | null;
  piSubmitted: boolean;
  error: string | null;
  createdAt: number;
  startedAt: number | null;
  endedAt: number | null;
};

export type SubagentReportOutboxRecord = {
  reportRequestId: string;
  agentId: string;
  ownerConversationId: string;
  turnNumber: number;
  status: 'completed' | 'errored';
  description: string;
  renderedMessage: string;
  createdAt: number;
  reportedAt: number | null;
  note: string | null;
};

export type InsertPendingAgentInput = {
  workingDir?: string | null;
  isolation?: SubagentIsolation | undefined;
  sourceRepoDir?: string | null | undefined;
  worktreePath?: string | null | undefined;
  worktreeBaseHead?: string | null | undefined;
  worktreeStatus?: WorktreeStatus | null | undefined;
  worktreeClonedDirs?: readonly string[] | undefined;
  id: string;
  treeId?: string | undefined;
  ownerConversationId: string;
  agentPath: string;
  parentAgentPath?: string | undefined;
  taskName: string;
  delegatedTask: string;
  delegatedRequestId: string;
  outreachOrigin?: TaskOrigin;
  parentRequestId?: string | null | undefined;
  childConversationId?: string | null | undefined;
  childNativeId?: number | null | undefined;
  childRequestId: string;
  description: string;
  prompt: string;
  modelId?: string | null | undefined;
  reasoningEffort?: ThinkingLevel | null | undefined;
  reportRequestId?: string | undefined;
};

export type ChildIdentity = {
  childConversationId: string;
  childNativeId: number;
};

export type DbRow = Record<string, string | number | null>;

export const optStr = (value: string | number | null | undefined): string | null =>
  value === null || value === undefined ? null : String(value);
export const optNum = (value: string | number | null | undefined): number | null =>
  value === null || value === undefined ? null : Number(value);

function parseStringArray(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

/** Derive a deterministic RFC 4122 UUIDv5 report request ID from a key. */
export function deterministicUuidV5(key: string): string {
  const hash = createHash('sha1').update(REPORT_REQUEST_NAMESPACE).update(key, 'utf8').digest();
  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** Derive a deterministic RFC 4122 UUIDv5 report request ID from an agent ID (and optional turn number). */
export function reportRequestIdFor(agentId: string, turnNumber = 1): string {
  const key = turnNumber <= 1 ? agentId : `${agentId}:turn:${turnNumber}`;
  return deterministicUuidV5(key);
}

/** Convert a durable ledger row into V2 tagged `AgentStatus`. */
export function toAgentStatus(
  row: SubagentRecord,
  changedFiles?: readonly string[] | undefined,
): AgentStatus {
  switch (row.status) {
    case 'pending_init':
      return { status: 'pending_init' };
    case 'running':
      return { status: 'running' };
    case 'interrupted':
      return { status: 'interrupted' };
    case 'completed': {
      const files = changedFiles ? [...new Set(changedFiles.filter(Boolean))] : [];
      return {
        status: 'completed',
        last_agent_message: row.lastAgentMessage ?? row.resultSummary ?? null,
        ...(files.length ? { changedFiles: files } : {}),
      };
    }
    case 'errored':
      return {
        status: 'errored',
        message: row.error?.trim() || 'The subagent stopped without an answer.',
      };
    case 'shutdown':
      return { status: 'shutdown' };
  }
}

export function toRecord(row: DbRow): SubagentRecord {
  const rawIsolation = optStr(row.isolation);
  const isolation: SubagentIsolation = rawIsolation === 'worktree' ? 'worktree' : 'shared';
  const rawWorktreeStatus = optStr(row.worktree_status);
  const worktreeStatus: WorktreeStatus | null =
    rawWorktreeStatus === 'active' ||
    rawWorktreeStatus === 'retained' ||
    rawWorktreeStatus === 'cleaned'
      ? rawWorktreeStatus
      : null;
  return {
    workingDir: optStr(row.working_dir),
    promoted: row.promoted === 1,
    isolation,
    sourceRepoDir: optStr(row.source_repo_dir),
    worktreePath: optStr(row.worktree_path),
    worktreeBaseHead: optStr(row.worktree_base_head),
    worktreeStatus,
    worktreeClonedDirs: parseStringArray(optStr(row.worktree_cloned_dirs_json)),
    id: String(row.id),
    treeId: String(row.tree_id ?? row.owner_conversation_id),
    ownerConversationId: String(row.owner_conversation_id),
    agentPath: String(row.agent_path),
    parentAgentPath: String(row.parent_agent_path ?? '/root'),
    taskName: String(row.task_name),
    delegatedTask: String(row.delegated_task ?? row.prompt),
    delegatedRequestId: String(row.delegated_request_id ?? row.child_request_id),
    outreachOrigin: row.outreach_origin as TaskOrigin,
    parentRequestId: optStr(row.parent_request_id),
    childConversationId: optStr(row.child_conversation_id),
    childNativeId: optNum(row.child_native_id),
    childRequestId: String(row.child_request_id),
    description: String(row.description),
    prompt: String(row.prompt),
    modelId: optStr(row.model_id),
    reasoningEffort: optStr(row.reasoning_effort) as ThinkingLevel | null,
    status: row.status as SubagentLedgerStatus,
    lastIdleStatus: optStr(row.last_idle_status) as IdleSubagentStatus | null,
    lastAgentMessage: optStr(row.last_agent_message),
    resultSummary: optStr(row.result_summary),
    error: optStr(row.error),
    turnCount: Number(row.turn_count ?? 1),
    reportRequestId: String(row.report_request_id),
    reportedAt: optNum(row.reported_at),
    cleanupPending: Number(row.cleanup_pending) !== 0,
    interruptPending: Number(row.interrupt_pending ?? 0) !== 0,
    initialized: Number(row.initialized ?? 0) !== 0,
    retired: Number(row.retired ?? 0) !== 0,
    createdAt: Number(row.created_at),
    startedAt: optNum(row.started_at),
    endedAt: optNum(row.ended_at),
  };
}

export function toMailboxRecord(row: DbRow): MailboxMessageRecord {
  return {
    seq: Number(row.seq),
    messageId: String(row.message_id),
    treeId: String(row.tree_id),
    recipientAgentId: String(row.recipient_agent_id),
    recipientPath: String(row.recipient_path),
    senderAgentId: String(row.sender_agent_id),
    senderPath: String(row.sender_path),
    kind: row.kind as MailboxMessageKind,
    body: String(row.body),
    triggerTurn: Number(row.trigger_turn) !== 0,
    wakeParent: Number(row.wake_parent) !== 0,
    subagentTurnNumber: optNum(row.subagent_turn_number),
    originRequestId: optStr(row.origin_request_id),
    routeKey: optStr(row.route_key),
    provenanceJson: String(row.provenance_json),
    deliveredAt: optNum(row.delivered_at),
    submissionId: optStr(row.submission_id),
    createdAt: Number(row.created_at),
  };
}

export function toMailboxBatchRecord(row: DbRow): MailboxBatchRecord {
  let reportMeta: MailboxBatchReportMeta | null = null;
  const rawMeta = optStr(row.report_meta_json);
  if (rawMeta) {
    try {
      const parsed = JSON.parse(rawMeta) as unknown;
      if (parsed && typeof parsed === 'object') reportMeta = parsed as MailboxBatchReportMeta;
    } catch {
      reportMeta = null;
    }
  }
  return {
    batchId: String(row.batch_id),
    treeId: String(row.tree_id),
    recipientAgentId: String(row.recipient_agent_id),
    deliveryKind: row.delivery_kind as MailboxBatchDeliveryKind,
    submissionId: String(row.submission_id),
    messageIds: parseStringArray(optStr(row.message_ids_json)),
    renderedPayload: String(row.rendered_payload),
    reportMeta,
    status: row.status as MailboxBatchStatus,
    createdAt: Number(row.created_at),
    deliveredAt: optNum(row.delivered_at),
  };
}

export function toFileChangeRecord(row: DbRow): SubagentFileChangeRecord {
  return {
    id: Number(row.id),
    treeId: String(row.tree_id),
    ownerConversationId: String(row.owner_conversation_id),
    agentId: String(row.agent_id),
    agentPath: String(row.agent_path),
    turnNumber: Number(row.turn_number),
    originRequestId: optStr(row.origin_request_id),
    filePath: String(row.file_path),
    toolName: String(row.tool_name),
    parentEntryId: optNum(row.parent_entry_id),
    changedAt: Number(row.changed_at),
  };
}

export function toSubmissionRecord(row: DbRow): SubagentSubmissionRecord {
  return {
    seq: Number(row.seq),
    agentId: String(row.agent_id),
    submissionId: String(row.submission_id),
    routeKey: optStr(row.route_key),
    parentRequestId: optStr(row.parent_request_id),
    message: String(row.message),
    kind: row.kind as SubagentSubmissionKind,
    status: row.status as SubagentSubmissionStatus,
    turnNumber: optNum(row.turn_number),
    piSubmitted: Number(row.pi_submitted) !== 0,
    error: optStr(row.error),
    createdAt: Number(row.created_at),
    startedAt: optNum(row.started_at),
    endedAt: optNum(row.ended_at),
  };
}

export function toOutboxRecord(row: DbRow): SubagentReportOutboxRecord {
  return {
    reportRequestId: String(row.report_request_id),
    agentId: String(row.agent_id),
    ownerConversationId: String(row.owner_conversation_id),
    turnNumber: Number(row.turn_number),
    status: row.status as 'completed' | 'errored',
    description: String(row.description),
    renderedMessage: String(row.rendered_message),
    createdAt: Number(row.created_at),
    reportedAt: optNum(row.reported_at),
    note: optStr(row.note),
  };
}
