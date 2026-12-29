import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AgentMode, AgentRole, AgentStatus, ThinkingLevel } from '@wivyn/protocol';
import { renderSubagentReportMessage } from './helpers.js';
import {
  type BaselineSnapshot,
  deserializeBaselines,
  deserializeEdits,
  type SerializedBaselineSnapshot,
  type SerializedWorkspaceFileEdit,
  type WorkspaceFileEdit,
} from './workspace.js';

const REPORT_REQUEST_NAMESPACE = Buffer.from('6b2f9e184c3d4f7a9a1e2c5b8d0f3a41', 'hex');

export const SUBAGENTS_SCHEMA = `
CREATE TABLE IF NOT EXISTS subagents (
  id TEXT PRIMARY KEY,
  owner_conversation_id TEXT NOT NULL,
  parent_request_id TEXT,
  outreach_origin TEXT NOT NULL DEFAULT 'unknown',
  child_conversation_id TEXT,
  child_native_id INTEGER,
  child_request_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('default', 'explorer', 'worker')),
  nickname TEXT,
  description TEXT NOT NULL,
  prompt TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'apply' CHECK(mode IN ('apply', 'dry_run')),
  model_id TEXT,
  thinking_level TEXT,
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
  turn_count INTEGER NOT NULL DEFAULT 1,
  report_request_id TEXT NOT NULL UNIQUE,
  reported_at INTEGER,
  cleanup_pending INTEGER NOT NULL DEFAULT 0 CHECK(cleanup_pending IN (0, 1)),
  redirect_submission_id TEXT,
  initialized INTEGER NOT NULL DEFAULT 0 CHECK(initialized IN (0, 1)),
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  ended_at INTEGER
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
  role TEXT NOT NULL CHECK(role IN ('default', 'explorer', 'worker')),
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

CREATE INDEX IF NOT EXISTS subagents_by_owner
  ON subagents(owner_conversation_id, created_at DESC);

CREATE INDEX IF NOT EXISTS subagents_by_owner_status
  ON subagents(owner_conversation_id, status);

CREATE INDEX IF NOT EXISTS subagents_by_status_reported
  ON subagents(status, reported_at);

CREATE INDEX IF NOT EXISTS subagents_cleanup_pending
  ON subagents(cleanup_pending) WHERE cleanup_pending = 1;

CREATE INDEX IF NOT EXISTS subagent_reports_by_agent
  ON subagent_reports(agent_id);

CREATE INDEX IF NOT EXISTS subagent_submissions_by_agent_status
  ON subagent_submissions(agent_id, status, seq ASC);

CREATE INDEX IF NOT EXISTS subagent_outbox_pending
  ON subagent_report_outbox(reported_at) WHERE reported_at IS NULL;

CREATE INDEX IF NOT EXISTS subagent_staged_by_owner
  ON subagent_staged_branches(owner_conversation_id, status);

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
  ownerConversationId: string;
  outreachOrigin: TaskOrigin;
  parentRequestId: string | null;
  childConversationId: string | null;
  childNativeId: number | null;
  childRequestId: string;
  role: AgentRole;
  nickname: string | null;
  description: string;
  prompt: string;
  mode: AgentMode;
  modelId: string | null;
  thinkingLevel: ThinkingLevel | null;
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
  turnCount: number;
  reportRequestId: string;
  reportedAt: number | null;
  cleanupPending: boolean;
  redirectSubmissionId: string | null;
  initialized: boolean;
  createdAt: number;
  startedAt: number | null;
  endedAt: number | null;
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
  role: AgentRole;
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
  turnNumber: number;
  projectCwd: string;
  description: string;
  edits: WorkspaceFileEdit[];
  baselines: Map<string, BaselineSnapshot>;
  status: StagedBranchStatus;
  createdAt: number;
  resolvedAt: number | null;
};

export type SubagentMergeEventRecord = {
  applicationCallId?: string;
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
  ownerConversationId: string;
  outreachOrigin?: TaskOrigin;
  parentRequestId?: string | null | undefined;
  childConversationId?: string | null | undefined;
  childNativeId?: number | null | undefined;
  childRequestId: string;
  role: AgentRole;
  nickname?: string | null | undefined;
  description: string;
  prompt: string;
  mode?: AgentMode | undefined;
  modelId?: string | null | undefined;
  thinkingLevel?: ThinkingLevel | null | undefined;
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

/** Derive a deterministic RFC 4122 UUIDv5 report request ID from an agent ID (and optional turn number). */
export function reportRequestIdFor(agentId: string, turnNumber = 1): string {
  const key = turnNumber <= 1 ? agentId : `${agentId}:turn:${turnNumber}`;
  const hash = createHash('sha1').update(REPORT_REQUEST_NAMESPACE).update(key, 'utf8').digest();
  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** Convert a durable ledger row into Codex's tagged `AgentStatus`. */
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
      return {
        status: 'completed',
        last_agent_message: row.lastAgentMessage ?? row.resultSummary ?? null,
        ...(ws?.changedFiles?.length ? { changedFiles: ws.changedFiles } : {}),
        ...(ws?.mergedFiles?.length ? { mergedFiles: ws.mergedFiles } : {}),
        ...(ws?.conflictFiles?.length ? { conflictFiles: ws.conflictFiles } : {}),
        ...(ws?.stagedBranch ? { stagedBranch: ws.stagedBranch } : {}),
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
    ownerConversationId: String(row.owner_conversation_id),
    outreachOrigin: row.outreach_origin as TaskOrigin,
    parentRequestId: optStr(row.parent_request_id),
    childConversationId: optStr(row.child_conversation_id),
    childNativeId: optNum(row.child_native_id),
    childRequestId: String(row.child_request_id),
    role: row.role as AgentRole,
    nickname: optStr(row.nickname),
    description: String(row.description),
    prompt: String(row.prompt),
    mode: (optStr(row.mode) as AgentMode | null) ?? 'apply',
    modelId: optStr(row.model_id),
    thinkingLevel: optStr(row.thinking_level) as ThinkingLevel | null,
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
    turnCount: Number(row.turn_count ?? 1),
    reportRequestId: String(row.report_request_id),
    reportedAt: optNum(row.reported_at),
    cleanupPending: Number(row.cleanup_pending) !== 0,
    redirectSubmissionId: optStr(row.redirect_submission_id),
    initialized: Number(row.initialized ?? 0) !== 0,
    createdAt: Number(row.created_at),
    startedAt: optNum(row.started_at),
    endedAt: optNum(row.ended_at),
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
    role: row.role as AgentRole,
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
  };
}

export function ensureSubagentsColumns(db: DatabaseSync): void {
  const cols = new Set(
    (db.prepare('PRAGMA table_info(subagents)').all() as Array<{ name: string }>).map(c => c.name),
  );
  const additions: Array<[string, string]> = [
    ['workspace_handle', 'TEXT'],
    ['workspace_mount_path', 'TEXT'],
    ['workspace_home_dir', 'TEXT'],
    ['last_agent_message', 'TEXT'],
    ['redirect_submission_id', 'TEXT'],
    ['initialized', 'INTEGER NOT NULL DEFAULT 0 CHECK(initialized IN (0, 1))'],
  ];
  for (const [name, ddl] of additions) {
    if (!cols.has(name)) {
      db.exec(`ALTER TABLE subagents ADD COLUMN ${name} ${ddl}`);
    }
  }
}

function mapLegacyRole(kind: string): AgentRole {
  if (kind === 'explore') return 'explorer';
  if (kind === 'general') return 'worker';
  if (kind === 'explorer' || kind === 'worker' || kind === 'default') return kind;
  return 'default';
}

function mapLegacyStatus(status: string): {
  status: SubagentLedgerStatus;
  lastIdle: IdleSubagentStatus | null;
  submissionStatus: SubagentSubmissionStatus;
} {
  switch (status) {
    case 'queued':
      return { status: 'pending_init', lastIdle: null, submissionStatus: 'submitting' };
    case 'running':
      return { status: 'running', lastIdle: null, submissionStatus: 'active' };
    case 'finished':
      return { status: 'completed', lastIdle: 'completed', submissionStatus: 'completed' };
    case 'failed':
      return { status: 'errored', lastIdle: 'errored', submissionStatus: 'failed' };
    case 'stopped':
    default:
      return { status: 'shutdown', lastIdle: 'interrupted', submissionStatus: 'aborted' };
  }
}

/**
 * One-time atomic migration from pre-M11 `background_tasks` rows into `subagents`,
 * `subagent_reports`, `subagent_submissions`, and `subagent_report_outbox` (H1).
 */
export function migrateLegacyBackgroundTasks(db: DatabaseSync, now: () => number): void {
  const table = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'background_tasks'")
    .get() as { name?: string } | undefined;
  if (!table?.name) return;

  const rows = db.prepare('SELECT * FROM background_tasks').all() as DbRow[];
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const old of rows) {
      const id = String(old.id);
      const ownerConversationId = String(old.owner_conversation_id);
      const parentRequestId = optStr(old.parent_request_id);
      const outreachOrigin = optStr(old.outreach_origin) ?? 'unknown';
      const childConversationId = optStr(old.child_conversation_id);
      const childNativeId = optNum(old.child_native_id);
      const childRequestId = String(old.child_request_id);
      const role = mapLegacyRole(String(old.kind ?? 'default'));
      const description = String(old.description ?? '');
      const prompt = String(old.prompt ?? '');
      const mapped = mapLegacyStatus(String(old.status ?? 'stopped'));
      const resultSummary = optStr(old.result_summary);
      const error = optStr(old.error);
      const reportRequestId = String(old.report_request_id ?? reportRequestIdFor(id, 1));
      const reportedAt = optNum(old.reported_at);
      const cleanupPending = Number(old.cleanup_pending ?? 0) !== 0 ? 1 : 0;
      const createdAt = Number(old.created_at ?? now());
      const startedAt = optNum(old.started_at);
      const endedAt = optNum(old.ended_at);
      const initialized = childConversationId !== null || mapped.status !== 'pending_init' ? 1 : 0;

      db.prepare(
        `INSERT INTO subagents (
          id, owner_conversation_id, parent_request_id, outreach_origin,
          child_conversation_id, child_native_id, child_request_id,
          role, nickname, description, prompt, mode, model_id, thinking_level,
          workspace_project_cwd, workspace_branch, workspace_handle, workspace_mount_path, workspace_home_dir,
          status, last_idle_status, last_agent_message, result_summary, error, workspace_report_json,
          turn_count, report_request_id, reported_at, cleanup_pending, redirect_submission_id, initialized,
          created_at, started_at, ended_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 'apply', NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?, ?, ?, ?, ?, NULL, 1, ?, ?, ?, NULL, ?, ?, ?, ?)
        ON CONFLICT(id) DO NOTHING`,
      ).run(
        id,
        ownerConversationId,
        parentRequestId,
        outreachOrigin,
        childConversationId,
        childNativeId,
        childRequestId,
        role,
        description,
        prompt,
        mapped.status,
        mapped.lastIdle,
        resultSummary,
        resultSummary,
        error,
        reportRequestId,
        reportedAt,
        cleanupPending,
        initialized,
        createdAt,
        startedAt,
        endedAt,
      );

      db.prepare(
        `INSERT INTO subagent_reports (report_request_id, agent_id, owner_conversation_id, turn_number, reported_at)
         VALUES (?, ?, ?, 1, ?)
         ON CONFLICT(report_request_id) DO NOTHING`,
      ).run(reportRequestId, id, ownerConversationId, reportedAt);

      db.prepare(
        `INSERT INTO subagent_submissions (
          agent_id, submission_id, parent_request_id, message, kind, status,
          turn_number, pi_submitted, workspace_report_json, error, created_at, started_at, ended_at
        ) VALUES (?, ?, ?, ?, 'initial', ?, 1, ?, NULL, ?, ?, ?, ?)
        ON CONFLICT(agent_id, submission_id) DO NOTHING`,
      ).run(
        id,
        childRequestId,
        parentRequestId,
        prompt,
        mapped.submissionStatus,
        mapped.status !== 'pending_init' ? 1 : 0,
        error,
        createdAt,
        startedAt,
        endedAt,
      );

      if ((mapped.status === 'completed' || mapped.status === 'errored') && reportedAt === null) {
        const rendered = renderSubagentReportMessage({
          id,
          status: mapped.status,
          role,
          nickname: null,
          description,
          answer: resultSummary,
          error,
        });
        db.prepare(
          `INSERT INTO subagent_report_outbox (
            report_request_id, agent_id, owner_conversation_id, turn_number,
            status, role, description, rendered_message, created_at, reported_at, note
          ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, NULL, NULL)
          ON CONFLICT(report_request_id) DO NOTHING`,
        ).run(
          reportRequestId,
          id,
          ownerConversationId,
          mapped.status,
          role,
          description,
          rendered,
          endedAt ?? createdAt,
        );
      }
    }

    db.exec('DROP TABLE background_tasks;');
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
