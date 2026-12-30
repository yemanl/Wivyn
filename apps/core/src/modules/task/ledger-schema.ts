import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AgentStatus, AgentWorkspaceMode, ThinkingLevel } from '@wivyn/protocol';
import {
  type BaselineSnapshot,
  deserializeBaselines,
  deserializeEdits,
  type SerializedBaselineSnapshot,
  type SerializedWorkspaceFileEdit,
  type WorkspaceFileEdit,
} from './workspace.js';

const REPORT_REQUEST_NAMESPACE = Buffer.from('6b2f9e184c3d4f7a9a1e2c5b8d0f3a41', 'hex');

export const SUBAGENTS_V2_SCHEMA = `
CREATE TABLE IF NOT EXISTS subagents (
  id TEXT PRIMARY KEY,
  tree_id TEXT NOT NULL,
  owner_conversation_id TEXT NOT NULL,
  agent_path TEXT NOT NULL,
  parent_agent_path TEXT NOT NULL DEFAULT '/root',
  task_name TEXT NOT NULL,
  parent_planning INTEGER NOT NULL DEFAULT 0 CHECK(parent_planning IN (0, 1)),
  workspace_mode TEXT NOT NULL DEFAULT 'shared' CHECK(workspace_mode IN ('shared', 'dry_run')),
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
  workspace_project_cwd TEXT,
  workspace_branch TEXT,
  workspace_handle TEXT,
  workspace_mount_path TEXT,
  workspace_home_dir TEXT,
  status TEXT NOT NULL CHECK(status IN ('pending_init', 'running', 'interrupted', 'completed', 'errored', 'shutdown')),
  last_idle_status TEXT CHECK(last_idle_status IN ('interrupted', 'completed', 'errored')),
  last_agent_message TEXT,
  result_summary TEXT,
  error TEXT,
  workspace_report_json TEXT,
  staged_branch TEXT,
  turn_count INTEGER NOT NULL DEFAULT 1,
  report_request_id TEXT NOT NULL UNIQUE,
  reported_at INTEGER,
  cleanup_pending INTEGER NOT NULL DEFAULT 0 CHECK(cleanup_pending IN (0, 1)),
  interrupt_pending INTEGER NOT NULL DEFAULT 0 CHECK(interrupt_pending IN (0, 1)),
  redirect_submission_id TEXT,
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
  message TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('initial', 'follow_up', 'interrupt')),
  status TEXT NOT NULL CHECK(status IN ('queued', 'submitting', 'active', 'completed', 'failed', 'aborted')),
  turn_number INTEGER,
  pi_submitted INTEGER NOT NULL DEFAULT 0 CHECK(pi_submitted IN (0, 1)),
  workspace_report_json TEXT,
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

CREATE TABLE IF NOT EXISTS subagent_staged_branches (
  branch TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  owner_conversation_id TEXT NOT NULL,
  parent_request_id TEXT,
  turn_number INTEGER NOT NULL,
  project_cwd TEXT NOT NULL,
  description TEXT NOT NULL,
  edits_json TEXT NOT NULL,
  baselines_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('staged', 'applying', 'applied', 'discarded', 'expired')),
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);

CREATE TABLE IF NOT EXISTS subagent_finalizations (
  agent_id TEXT PRIMARY KEY,
  turn_number INTEGER NOT NULL,
  owner_conversation_id TEXT NOT NULL,
  request_id TEXT,
  project_cwd TEXT NOT NULL,
  after_entry INTEGER,
  edits_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS subagent_applications (
  branch TEXT PRIMARY KEY REFERENCES subagent_staged_branches(branch),
  application_id TEXT NOT NULL UNIQUE,
  request_id TEXT,
  after_entry INTEGER,
  outcome TEXT NOT NULL,
  edits_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS subagent_merge_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT NOT NULL,
  turn_number INTEGER NOT NULL,
  owner_conversation_id TEXT NOT NULL,
  parent_request_id TEXT,
  applied_after_entry_id INTEGER,
  applied_at INTEGER NOT NULL,
  changed_files_json TEXT NOT NULL,
  merged_files_json TEXT NOT NULL,
  conflict_files_json TEXT NOT NULL,
  staged_branch TEXT,
  UNIQUE(agent_id, turn_number)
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

CREATE INDEX IF NOT EXISTS subagent_staged_by_owner
  ON subagent_staged_branches(owner_conversation_id, status);

CREATE INDEX IF NOT EXISTS subagent_staged_by_request
  ON subagent_staged_branches(owner_conversation_id, parent_request_id, status);

CREATE INDEX IF NOT EXISTS subagent_merge_events_by_request
  ON subagent_merge_events(owner_conversation_id, parent_request_id, id ASC);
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
export type SubagentSubmissionKind = 'initial' | 'follow_up' | 'interrupt';
export type SubagentSubmissionStatus =
  | 'queued'
  | 'submitting'
  | 'active'
  | 'completed'
  | 'failed'
  | 'aborted';
export type StagedBranchStatus = 'staged' | 'applying' | 'applied' | 'discarded' | 'expired';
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

export type WorkspaceReport = {
  changedFiles?: string[];
  mergedFiles?: string[];
  conflictFiles?: string[];
  conflictDetails?: string[];
  stagedBranch?: string;
  stagedPreview?: string;
};

export type SubagentRecord = {
  id: string;
  treeId: string;
  ownerConversationId: string;
  agentPath: string;
  parentAgentPath: string;
  taskName: string;
  parentPlanning: boolean;
  workspaceMode: AgentWorkspaceMode;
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
  workspaceProjectCwd: string | null;
  workspaceBranch: string | null;
  workspaceHandle: string | null;
  workspaceMountPath: string | null;
  workspaceHomeDir: string | null;
  status: SubagentLedgerStatus;
  lastIdleStatus: IdleSubagentStatus | null;
  lastAgentMessage: string | null;
  resultSummary: string | null;
  error: string | null;
  workspaceReport: WorkspaceReport | null;
  stagedBranch: string | null;
  turnCount: number;
  reportRequestId: string;
  reportedAt: number | null;
  cleanupPending: boolean;
  interruptPending: boolean;
  redirectSubmissionId: string | null;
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

export type SubagentSubmissionRecord = {
  seq: number;
  agentId: string;
  submissionId: string;
  parentRequestId: string | null;
  message: string;
  kind: SubagentSubmissionKind;
  status: SubagentSubmissionStatus;
  turnNumber: number | null;
  piSubmitted: boolean;
  workspaceReport: WorkspaceReport | null;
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

export type StagedBranchRecord = {
  branch: string;
  agentId: string;
  ownerConversationId: string;
  parentRequestId: string | null;
  turnNumber: number;
  projectCwd: string;
  description: string;
  edits: WorkspaceFileEdit[];
  baselines: Map<string, BaselineSnapshot>;
  status: StagedBranchStatus;
  createdAt: number;
  resolvedAt: number | null;
};

export type StagedBranchSummary = {
  readonly branch: string;
  readonly agentId: string;
  readonly ownerConversationId: string;
  readonly parentRequestId: string | null;
  readonly turnNumber: number;
  readonly status: StagedBranchStatus;
  readonly createdAt: number;
};

export type SubagentMergeEventRecord = {
  applicationCallId?: string;
  agentPath?: string;
  source?: 'shared_workspace' | 'agent_branch' | 'merge';
  id: number;
  agentId: string;
  turnNumber: number;
  ownerConversationId: string;
  parentRequestId: string | null;
  appliedAfterEntryId: number | null;
  appliedAt: number;
  changedFiles: string[];
  mergedFiles: string[];
  conflictFiles: string[];
  stagedBranch: string | null;
};

export type InsertPendingAgentInput = {
  id: string;
  treeId?: string | undefined;
  ownerConversationId: string;
  agentPath: string;
  parentAgentPath?: string | undefined;
  taskName: string;
  parentPlanning: boolean;
  workspaceMode: AgentWorkspaceMode;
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
  workspaceProjectCwd?: string | null | undefined;
  workspaceBranch?: string | null | undefined;
  workspaceHandle?: string | null | undefined;
  workspaceMountPath?: string | null | undefined;
  workspaceHomeDir?: string | null | undefined;
  reportRequestId?: string | undefined;
};

export type ChildIdentity = {
  childConversationId: string;
  childNativeId: number;
};

export type DbRow = Record<string, string | number | null>;

const optStr = (value: string | number | null | undefined): string | null =>
  value === null || value === undefined ? null : String(value);
const optNum = (value: string | number | null | undefined): number | null =>
  value === null || value === undefined ? null : Number(value);

function parseWorkspaceReport(raw: string | null): WorkspaceReport | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as WorkspaceReport) : null;
  } catch {
    return null;
  }
}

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
export function toAgentStatus(row: SubagentRecord): AgentStatus {
  switch (row.status) {
    case 'pending_init':
      return { status: 'pending_init' };
    case 'running':
      return { status: 'running' };
    case 'interrupted':
      return { status: 'interrupted' };
    case 'completed': {
      const ws = row.workspaceReport;
      const staged = row.stagedBranch ?? ws?.stagedBranch;
      return {
        status: 'completed',
        last_agent_message: row.lastAgentMessage ?? row.resultSummary ?? null,
        ...(ws?.changedFiles?.length ? { changedFiles: ws.changedFiles } : {}),
        ...(staged ? { stagedBranch: staged } : {}),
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
  return {
    id: String(row.id),
    treeId: String(row.tree_id ?? row.owner_conversation_id),
    ownerConversationId: String(row.owner_conversation_id),
    agentPath: String(row.agent_path),
    parentAgentPath: String(row.parent_agent_path ?? '/root'),
    taskName: String(row.task_name),
    parentPlanning: Number(row.parent_planning ?? 0) !== 0,
    workspaceMode: (optStr(row.workspace_mode) as AgentWorkspaceMode | null) ?? 'shared',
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
    workspaceProjectCwd: optStr(row.workspace_project_cwd),
    workspaceBranch: optStr(row.workspace_branch),
    workspaceHandle: optStr(row.workspace_handle),
    workspaceMountPath: optStr(row.workspace_mount_path),
    workspaceHomeDir: optStr(row.workspace_home_dir),
    status: row.status as SubagentLedgerStatus,
    lastIdleStatus: optStr(row.last_idle_status) as IdleSubagentStatus | null,
    lastAgentMessage: optStr(row.last_agent_message),
    resultSummary: optStr(row.result_summary),
    error: optStr(row.error),
    workspaceReport: parseWorkspaceReport(optStr(row.workspace_report_json)),
    stagedBranch: optStr(row.staged_branch),
    turnCount: Number(row.turn_count ?? 1),
    reportRequestId: String(row.report_request_id),
    reportedAt: optNum(row.reported_at),
    cleanupPending: Number(row.cleanup_pending) !== 0,
    interruptPending: Number(row.interrupt_pending ?? 0) !== 0,
    redirectSubmissionId: optStr(row.redirect_submission_id),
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
    parentRequestId: optStr(row.parent_request_id),
    message: String(row.message),
    kind: row.kind as SubagentSubmissionKind,
    status: row.status as SubagentSubmissionStatus,
    turnNumber: optNum(row.turn_number),
    piSubmitted: Number(row.pi_submitted) !== 0,
    workspaceReport: parseWorkspaceReport(optStr(row.workspace_report_json)),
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

export function toStagedBranchRecord(row: DbRow): StagedBranchRecord {
  const rawEdits = JSON.parse(String(row.edits_json)) as SerializedWorkspaceFileEdit[];
  const rawBaselines = JSON.parse(String(row.baselines_json)) as Record<string, SerializedBaselineSnapshot>;
  return {
    branch: String(row.branch),
    agentId: String(row.agent_id),
    ownerConversationId: String(row.owner_conversation_id),
    parentRequestId: optStr(row.parent_request_id),
    turnNumber: Number(row.turn_number),
    projectCwd: String(row.project_cwd),
    description: String(row.description),
    edits: deserializeEdits(rawEdits),
    baselines: deserializeBaselines(rawBaselines),
    status: row.status as StagedBranchStatus,
    createdAt: Number(row.created_at),
    resolvedAt: optNum(row.resolved_at),
  };
}

export function toMergeEventRecord(row: DbRow): SubagentMergeEventRecord {
  return {
    id: Number(row.id),
    agentId: String(row.agent_id),
    turnNumber: Number(row.turn_number),
    ownerConversationId: String(row.owner_conversation_id),
    parentRequestId: optStr(row.parent_request_id),
    appliedAfterEntryId: optNum(row.applied_after_entry_id),
    appliedAt: Number(row.applied_at),
    changedFiles: parseStringArray(optStr(row.changed_files_json)),
    mergedFiles: parseStringArray(optStr(row.merged_files_json)),
    conflictFiles: parseStringArray(optStr(row.conflict_files_json)),
    stagedBranch: optStr(row.staged_branch),
    source: 'merge',
  };
}

function tableColumns(db: DatabaseSync, tableName: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
  return new Set(rows.map(c => c.name));
}

function tableExists(db: DatabaseSync, tableName: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName) as { name?: string } | undefined;
  return Boolean(row?.name);
}

/**
 * Atomically migrates any pre-M12 V1 `subagents` or `subagent_report_outbox` tables
 * (UUID-only rows, `role` column, `mode IN ('apply', 'dry_run')`, missing `tree_id`/`agent_path`)
 * into the clean V2 schema, retiring legacy rows safely so startup never crashes.
 */
export function migrateV1SchemaIfNeeded(db: DatabaseSync, now: () => number): void {
  if (tableExists(db, 'subagents')) {
    const cols = tableColumns(db, 'subagents');
    const isV1 = !cols.has('agent_path') || !cols.has('tree_id') || cols.has('role');
    if (isV1) {
      const legacyRows = db.prepare('SELECT * FROM subagents').all() as DbRow[];
      db.exec('BEGIN IMMEDIATE');
      try {
        db.exec('ALTER TABLE subagents RENAME TO subagents_v1_legacy');
        db.exec(SUBAGENTS_V2_SCHEMA);
        const ts = now();
        for (const old of legacyRows) {
          const id = String(old.id);
          const ownerConversationId = String(old.owner_conversation_id);
          const safeTaskName = `legacy_${id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 12).toLowerCase() || 'task'}`;
          const agentPath = `/legacy/${id}`;
          const mode = optStr(old.mode) === 'dry_run' ? 'dry_run' : 'shared';
          const prompt = String(old.prompt ?? '');
          const childRequestId = String(old.child_request_id ?? id);
          const hasPersistedLease = Boolean(
            optStr(old.workspace_handle) ||
              optStr(old.workspace_branch) ||
              optStr(old.workspace_mount_path) ||
              optStr(old.workspace_home_dir),
          );
          const oldStatus = optStr(old.status);
          const hasPendingSub = tableExists(db, 'subagent_submissions')
            ? Boolean(
                db
                  .prepare(
                    "SELECT 1 AS found FROM subagent_submissions WHERE agent_id = ? AND status IN ('queued', 'submitting', 'active') LIMIT 1",
                  )
                  .get(id),
              )
            : false;
          const wasActive =
            oldStatus === 'pending_init' ||
            oldStatus === 'running' ||
            Boolean(optStr(old.redirect_submission_id)) ||
            hasPendingSub;
          const cleanupPending =
            Number(old.cleanup_pending ?? 0) !== 0 || hasPersistedLease || wasActive ? 1 : 0;
          if (hasPendingSub) {
            db.prepare(
              "UPDATE subagent_submissions SET status = 'aborted', error = COALESCE(error, 'retired_v1_migration'), ended_at = COALESCE(ended_at, ?) WHERE agent_id = ? AND status IN ('queued', 'submitting', 'active')",
            ).run(ts, id);
          }
          const rawWsReport = parseWorkspaceReport(optStr(old.workspace_report_json));
          db.prepare(
            `INSERT INTO subagents (
              id, tree_id, owner_conversation_id, agent_path, parent_agent_path, task_name,
              parent_planning, workspace_mode, delegated_task, delegated_request_id,
              parent_request_id, outreach_origin, child_conversation_id, child_native_id, child_request_id,
              description, prompt, model_id, reasoning_effort,
              workspace_project_cwd, workspace_branch, workspace_handle, workspace_mount_path, workspace_home_dir,
              status, last_idle_status, last_agent_message, result_summary, error, workspace_report_json, staged_branch,
              turn_count, report_request_id, reported_at, cleanup_pending, redirect_submission_id,
              initialized, retired, created_at, started_at, ended_at
            ) VALUES (?, ?, ?, ?, '/root', ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'shutdown', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, ?)
            ON CONFLICT(id) DO NOTHING`,
          ).run(
            id,
            ownerConversationId,
            ownerConversationId,
            agentPath,
            safeTaskName,
            mode,
            prompt,
            childRequestId,
            optStr(old.parent_request_id),
            optStr(old.outreach_origin) ?? 'unknown',
            optStr(old.child_conversation_id),
            optNum(old.child_native_id),
            childRequestId,
            String(old.description ?? safeTaskName),
            prompt,
            optStr(old.model_id),
            optStr(old.thinking_level),
            optStr(old.workspace_project_cwd),
            optStr(old.workspace_branch),
            optStr(old.workspace_handle),
            optStr(old.workspace_mount_path),
            optStr(old.workspace_home_dir),
            optStr(old.last_idle_status) ?? 'interrupted',
            optStr(old.last_agent_message),
            optStr(old.result_summary),
            optStr(old.error),
            optStr(old.workspace_report_json),
            rawWsReport?.stagedBranch ?? null,
            Number(old.turn_count ?? 1),
            String(old.report_request_id ?? reportRequestIdFor(id, 1)),
            optNum(old.reported_at) ?? ts,
            cleanupPending,
            Number(old.initialized ?? 0) !== 0 ? 1 : 0,
            Number(old.created_at ?? ts),
            optNum(old.started_at),
            optNum(old.ended_at) ?? ts,
          );
        }
        db.exec('DROP TABLE subagents_v1_legacy');
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    } else if (!cols.has('interrupt_pending')) {
      db.exec('ALTER TABLE subagents ADD COLUMN interrupt_pending INTEGER NOT NULL DEFAULT 0 CHECK(interrupt_pending IN (0, 1))');
    }
  }

  if (tableExists(db, 'subagent_report_outbox')) {
    const outboxCols = tableColumns(db, 'subagent_report_outbox');
    if (outboxCols.has('role')) {
      const legacyOutbox = db.prepare('SELECT * FROM subagent_report_outbox').all() as DbRow[];
      db.exec('BEGIN IMMEDIATE');
      try {
        db.exec('ALTER TABLE subagent_report_outbox RENAME TO subagent_report_outbox_v1_legacy');
        db.exec(SUBAGENTS_V2_SCHEMA);
        const ts = now();
        for (const old of legacyOutbox) {
          db.prepare(
            `INSERT INTO subagent_report_outbox (
              report_request_id, agent_id, owner_conversation_id, turn_number,
              status, description, rendered_message, created_at, reported_at, note
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(report_request_id) DO NOTHING`,
          ).run(
            String(old.report_request_id),
            String(old.agent_id),
            String(old.owner_conversation_id),
            Number(old.turn_number ?? 1),
            String(old.status) === 'completed' ? 'completed' : 'errored',
            String(old.description ?? ''),
            String(old.rendered_message ?? ''),
            Number(old.created_at ?? ts),
            optNum(old.reported_at) ?? ts,
            optStr(old.note) ?? 'retired_v1_migration',
          );
        }
        db.exec('DROP TABLE subagent_report_outbox_v1_legacy');
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
  }

  if (tableExists(db, 'subagent_staged_branches')) {
    const stagedCols = tableColumns(db, 'subagent_staged_branches');
    if (!stagedCols.has('parent_request_id')) {
      db.exec('ALTER TABLE subagent_staged_branches ADD COLUMN parent_request_id TEXT');
    }
  }

  if (tableExists(db, 'background_tasks')) {
    db.exec(SUBAGENTS_V2_SCHEMA);
    const rows = db.prepare('SELECT * FROM background_tasks').all() as DbRow[];
    db.exec('BEGIN IMMEDIATE');
    try {
      const ts = now();
      for (const old of rows) {
        const id = String(old.id);
        const ownerConversationId = String(old.owner_conversation_id);
        const safeTaskName = `legacy_${id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 12).toLowerCase() || 'task'}`;
        const prompt = String(old.prompt ?? '');
        const childRequestId = String(old.child_request_id ?? id);
        db.prepare(
          `INSERT INTO subagents (
            id, tree_id, owner_conversation_id, agent_path, parent_agent_path, task_name,
            parent_planning, workspace_mode, delegated_task, delegated_request_id,
            parent_request_id, outreach_origin, child_conversation_id, child_native_id, child_request_id,
            description, prompt, model_id, reasoning_effort,
            status, last_idle_status, last_agent_message, result_summary, error,
            turn_count, report_request_id, reported_at, cleanup_pending, initialized, retired,
            created_at, started_at, ended_at
          ) VALUES (?, ?, ?, ?, '/root', ?, 0, 'shared', ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'shutdown', 'interrupted', ?, ?, ?, 1, ?, ?, ?, 1, 1, ?, ?, ?)
          ON CONFLICT(id) DO NOTHING`,
        ).run(
          id,
          ownerConversationId,
          ownerConversationId,
          `/legacy/${id}`,
          safeTaskName,
          prompt,
          childRequestId,
          optStr(old.parent_request_id),
          optStr(old.outreach_origin) ?? 'unknown',
          optStr(old.child_conversation_id),
          optNum(old.child_native_id),
          childRequestId,
          String(old.description ?? safeTaskName),
          prompt,
          optStr(old.result_summary),
          optStr(old.result_summary),
          optStr(old.error),
          String(old.report_request_id ?? reportRequestIdFor(id, 1)),
          optNum(old.reported_at) ?? ts,
          Number(old.cleanup_pending ?? 0) !== 0 ||
            optStr(old.status) === 'pending_init' ||
            optStr(old.status) === 'running'
            ? 1
            : 0,
          Number(old.created_at ?? ts),
          optNum(old.started_at),
          optNum(old.ended_at) ?? ts,
        );
      }
      db.exec('DROP TABLE background_tasks');
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}
