import {
  type Automation,
  type AutomationDelivery,
  type AutomationDeliveryChannel,
  type Briefing,
  type BriefingConnectorHealth,
  type BriefingConnectorHealthStatus,
  type BriefingDeliveryChannel,
  type BriefingKind,
  type BriefingOutcome,
  type BriefingSchedule,
  type BriefingSchedulePatch,
  type BriefingSections,
  type DeliveryChannel,
  type DigestItem,
  type DigestItemStatus,
  type DigestSourceKind,
  ModuleError,
  type Notice,
  type OverrideMode,
  type OverrideScopeKind,
  type ProactiveLedgerEntry,
  type ProactivityDecision,
  type ProactivityOverride,
  type ProactivityPreferences,
  type ProactivitySourceKind,
  type ProactivityUrgency,
  type ProactivityUsage,
  proactivity as proactivityContract,
  type QuietHoursConfig,
  type QuietHoursPatch,
  type RemoveOverrideInput,
  type SetOverrideInput,
} from '@wivyn/protocol';

export {
  proactivityContract,
  type Briefing,
  type BriefingConnectorHealth,
  type BriefingConnectorHealthStatus,
  type BriefingDeliveryChannel,
  type BriefingKind,
  type BriefingOutcome,
  type BriefingSchedule,
  type BriefingSchedulePatch,
  type BriefingSections,
  type DeliveryChannel,
  type DigestItem,
  type DigestItemStatus,
  type DigestSourceKind,
  type OverrideMode,
  type OverrideScopeKind,
  type ProactiveLedgerEntry,
  type ProactivityDecision,
  type ProactivityOverride,
  type ProactivityPreferences,
  type ProactivitySourceKind,
  type ProactivityUrgency,
  type ProactivityUsage,
  type QuietHoursConfig,
  type QuietHoursPatch,
  type RemoveOverrideInput,
  type SetOverrideInput,
};

export const DIGEST_MAX_AGE_MS = 7 * 86_400_000;
export const DIGEST_MAX_ITEMS_PER_BRIEFING = 50;
export const BRIEFING_CATCHUP_WINDOW_MS = 4 * 3_600_000;
export const BRIEFING_POLL_INTERVAL_MS = 30_000;
export const MAX_BODY_PREVIEW_CHARS = 500;
export const MAX_BRIEFING_RENDERED_CHARS = 4_000;
export const MAX_TITLE_CHARS = 300;
export const MAX_SUMMARY_CHARS = 2_000;
export const TOPIC_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export function normalizeTopicSlug(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  if (!TOPIC_SLUG_RE.test(trimmed)) {
    throw new ModuleError('invalid_topic');
  }
  return trimmed;
}

export const PROACTIVITY_SCHEMA = `
CREATE TABLE IF NOT EXISTS proactivity_preferences (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  quiet_enabled INTEGER NOT NULL DEFAULT 1,
  quiet_start_minute INTEGER NOT NULL DEFAULT 1380
    CHECK(quiet_start_minute BETWEEN 0 AND 1439),
  quiet_end_minute INTEGER NOT NULL DEFAULT 480
    CHECK(quiet_end_minute BETWEEN 0 AND 1439),
  timezone TEXT NOT NULL,
  max_per_hour INTEGER NOT NULL DEFAULT 4 CHECK(max_per_hour BETWEEN 0 AND 100),
  max_per_day INTEGER NOT NULL DEFAULT 16 CHECK(max_per_day BETWEEN 0 AND 500),
  default_delivery TEXT NOT NULL DEFAULT 'desktop'
    CHECK(default_delivery IN ('desktop', 'telegram', 'both')),
  briefing_morning_enabled INTEGER NOT NULL DEFAULT 1,
  briefing_morning_minute INTEGER NOT NULL DEFAULT 510
    CHECK(briefing_morning_minute BETWEEN 0 AND 1439),
  briefing_evening_enabled INTEGER NOT NULL DEFAULT 0,
  briefing_evening_minute INTEGER NOT NULL DEFAULT 1140
    CHECK(briefing_evening_minute BETWEEN 0 AND 1439),
  briefing_delivery TEXT NOT NULL DEFAULT 'default'
    CHECK(briefing_delivery IN ('default', 'desktop', 'telegram', 'both')),
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS proactivity_overrides (
  scope_kind TEXT NOT NULL CHECK(scope_kind IN ('topic', 'routine')),
  scope_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('allow', 'digest', 'muted')),
  delivery_channel TEXT
    CHECK(delivery_channel IS NULL OR delivery_channel IN ('desktop', 'telegram', 'both')),
  muted_until INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(scope_kind, scope_id)
);

CREATE TABLE IF NOT EXISTS briefings (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('morning', 'evening', 'on_demand')),
  slot_key TEXT,
  window_start_at INTEGER NOT NULL,
  window_end_at INTEGER NOT NULL,
  outcome TEXT NOT NULL
    CHECK(outcome IN ('delivered', 'silent_no_changes', 'deferred', 'failed')),
  digest_item_count INTEGER NOT NULL DEFAULT 0,
  task_change_count INTEGER NOT NULL DEFAULT 0,
  routine_change_count INTEGER NOT NULL DEFAULT 0,
  memory_change_count INTEGER NOT NULL DEFAULT 0,
  connector_issue_count INTEGER NOT NULL DEFAULT 0,
  fingerprint TEXT,
  sections_json TEXT CHECK(sections_json IS NULL OR json_valid(sections_json)),
  rendered_text TEXT,
  delivery_channels_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(delivery_channels_json)),
  created_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS briefings_slot_key
  ON briefings(slot_key) WHERE slot_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS briefings_created
  ON briefings(created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS digest_items (
  id TEXT PRIMARY KEY,
  dedup_key TEXT NOT NULL,
  source_kind TEXT NOT NULL
    CHECK(source_kind IN ('routine', 'reminder', 'presence', 'task', 'system')),
  source_id TEXT NOT NULL,
  automation_id TEXT,
  topic TEXT,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  conversation_id TEXT,
  request_id TEXT,
  delivery_channel TEXT NOT NULL DEFAULT 'desktop'
    CHECK(delivery_channel IN ('desktop', 'telegram', 'both')),
  delivery_target TEXT,
  reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending', 'included', 'expired', 'dropped')),
  briefing_id TEXT REFERENCES briefings(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  included_at INTEGER
);

CREATE UNIQUE INDEX IF NOT EXISTS digest_items_dedup
  ON digest_items(dedup_key);
CREATE INDEX IF NOT EXISTS digest_items_status_created
  ON digest_items(status, created_at ASC);
CREATE INDEX IF NOT EXISTS digest_items_briefing
  ON digest_items(briefing_id) WHERE briefing_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS task_report_turns (
  turn_id TEXT NOT NULL,
  dedup_key TEXT NOT NULL,
  PRIMARY KEY(turn_id, dedup_key)
);

CREATE TABLE IF NOT EXISTS outreach_routes (
  source TEXT NOT NULL,
  route TEXT NOT NULL CHECK(json_valid(route)),
  PRIMARY KEY(source, route)
);

CREATE TABLE IF NOT EXISTS briefing_receipts (
  call_key TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  result TEXT NOT NULL CHECK(json_valid(result)),
  routes TEXT NOT NULL CHECK(json_valid(routes))
);
CREATE INDEX IF NOT EXISTS receipts_by_request ON briefing_receipts(request_id);

CREATE TABLE IF NOT EXISTS briefing_versions (
  key TEXT PRIMARY KEY,
  version TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS telegram_requests (
  request_id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS proactive_ledger (
  id TEXT PRIMARY KEY,
  dedup_key TEXT NOT NULL,
  source_kind TEXT NOT NULL
    CHECK(source_kind IN ('routine', 'reminder', 'presence', 'briefing', 'task', 'system')),
  source_id TEXT NOT NULL,
  topic TEXT,
  urgency TEXT NOT NULL CHECK(urgency IN ('urgent', 'normal', 'digest')),
  decision TEXT NOT NULL CHECK(decision IN (
    'pending', 'delivered', 'buffered_digest', 'deferred_quiet',
    'suppressed_muted', 'suppressed_budget', 'suppressed_dedup',
    'suppressed_no_channel', 'failed'
  )),
  reason TEXT NOT NULL,
  channels_attempted_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(channels_attempted_json)),
  channels_delivered_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(channels_delivered_json)),
  counts_toward_budget INTEGER NOT NULL DEFAULT 0 CHECK(counts_toward_budget IN (0, 1)),
  conversation_id TEXT,
  request_id TEXT,
  title TEXT NOT NULL,
  body_preview TEXT,
  budget_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS proactive_ledger_terminal_dedup
  ON proactive_ledger(dedup_key)
  WHERE decision IN ('pending', 'delivered', 'buffered_digest');
CREATE INDEX IF NOT EXISTS proactive_ledger_budget
  ON proactive_ledger(counts_toward_budget, created_at DESC);
CREATE INDEX IF NOT EXISTS proactive_ledger_source
  ON proactive_ledger(source_kind, created_at DESC);

CREATE TABLE IF NOT EXISTS proactive_dispatches (
  ledger_id TEXT PRIMARY KEY REFERENCES proactive_ledger(id) ON DELETE CASCADE,
  dedup_key TEXT NOT NULL,
  source_kind TEXT NOT NULL
    CHECK(source_kind IN ('routine', 'reminder', 'presence', 'briefing', 'task', 'system')),
  source_id TEXT NOT NULL,
  route_json TEXT CHECK(route_json IS NULL OR json_valid(route_json)),
  desktop_pending INTEGER NOT NULL DEFAULT 0 CHECK(desktop_pending IN (0, 1)),
  desktop_delivered INTEGER NOT NULL DEFAULT 0 CHECK(desktop_delivered IN (0, 1)),
  desktop_payload_json TEXT CHECK(desktop_payload_json IS NULL OR json_valid(desktop_payload_json)),
  telegram_pending_chats_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(telegram_pending_chats_json)),
  telegram_delivered_chats_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(telegram_delivered_chats_json)),
  telegram_payload_json TEXT CHECK(telegram_payload_json IS NULL OR json_valid(telegram_payload_json)),
  counts_toward_budget INTEGER NOT NULL DEFAULT 0 CHECK(counts_toward_budget IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS proactive_dispatches_updated
  ON proactive_dispatches(updated_at ASC);

CREATE TABLE IF NOT EXISTS briefing_pending_commits (
  briefing_id TEXT PRIMARY KEY,
  ledger_id TEXT NOT NULL REFERENCES proactive_ledger(id) ON DELETE CASCADE,
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  created_at INTEGER NOT NULL
);
`;

export type ProactivityPreferencesPatch = {
  quietHours?: QuietHoursPatch | undefined;
  maxPerHour?: number | undefined;
  maxPerDay?: number | undefined;
  defaultDelivery?: DeliveryChannel | undefined;
  briefings?: BriefingSchedulePatch | undefined;
  setOverrides?: readonly SetOverrideInput[] | undefined;
  removeOverrides?: readonly RemoveOverrideInput[] | undefined;
};

export type DigestItemRecord = DigestItem & {
  automationId: string | null;
};

export type TelegramDispatchPayload = {
  progress?: Record<string, number>;
  defaultText?: string | undefined;
  perChat?: Record<string, string> | undefined;
};

export type ProactiveDispatchRecord = {
  ledgerId: string;
  dedupKey: string;
  sourceKind: ProactivitySourceKind;
  sourceId: string;
  route: Route | null;
  desktopPending: boolean;
  desktopDelivered: boolean;
  desktopPayload: Notice | null;
  telegramPendingChats: string[];
  telegramDeliveredChats: string[];
  telegramPayload: TelegramDispatchPayload | null;
  countsTowardBudget: boolean;
  createdAt: number;
  updatedAt: number;
};

export type PendingBriefingCommitRecord = {
  briefingId: string;
  ledgerId: string;
  payloadJson: string;
  createdAt: number;
};

export type ProactiveCandidate = {
  contributorTaskIds?: readonly string[] | undefined;
  constraints?: Route[];
  dedupKey: string;
  sourceKind: ProactivitySourceKind;
  sourceId: string;
  automationId?: string | null | undefined;
  topic?: string | null | undefined;
  urgency: ProactivityUrgency;
  delivery?: AutomationDelivery | undefined;
  channelOverride?: AutomationDeliveryChannel | undefined;
  deliveryTarget?: string | null | undefined;
  restrictToChannels?: readonly ('desktop' | 'telegram')[] | undefined;
  deferInsteadOfDigestOnQuiet?: boolean | undefined;
  title: string;
  body: string;
  telegramText?: string | undefined;
  telegramPerChatTexts?: Record<string, string> | undefined;
  conversationId?: string | null | undefined;
  requestId?: string | null | undefined;
  noticeEventId?: string | undefined;
  noticeKind?: Notice['kind'] | undefined;
  unresolvedOrigin?: boolean;
  durationMs?: number | undefined;
};

export type ProactiveDeliveryOutcome = {
  decision: ProactivityDecision;
  reason: string;
  deliveredChannels: DeliveryChannel[];
  sentCount?: number;
  deliveredChatIds: string[];
  failedChatIds: string[];
};

export type ProactiveSubmitResult = {
  decision: ProactivityDecision;
  reason: string;
  ledgerId: string;
  approvedChannels: DeliveryChannel[];
  sanitizedTitle: string;
  sanitizedBody: string;
  delivery: Promise<ProactiveDeliveryOutcome>;
};

export type Origin = {
  owner?: boolean;
  runId?: string | undefined;
  taskId?: string | undefined;
  turn?: { conversationId: string; requestId: string };
  taskTurn?: { ownerConversationId: string; agentId: string; turnNumber: number };
  contributors?: string[] | undefined;
};
export type Route = {
  storedChannel?: DeliveryChannel;
  storedMode?: AutomationDelivery;
  urgent?: boolean;
  constraints?: Route[];
} & Pick<
  ProactiveCandidate,
  'sourceKind' | 'topic' | 'automationId' | 'delivery' | 'channelOverride' | 'deliveryTarget'
>;

export type ProactivityApi = {
  captureRoutine(key: string, automation: Automation, internal?: boolean, parentRunId?: string): void;
  captureTasks(ids: string[], origin: Origin): import('../task/ledger.js').TaskOrigin;
  captureMemory(changes: import('../memory/types.js').BriefingKeys, origin?: Origin): void;
  canReply(requestId: string, chatId: string): boolean;
  getPreferences(): ProactivityPreferences;
  getQuietHours(): QuietHoursConfig;
  isInQuietHours(nowMs?: number): boolean;
  updatePreferences(patch: ProactivityPreferencesPatch): ProactivityPreferences;
  setOverride(input: SetOverrideInput): ProactivityOverride;
  removeOverride(scopeKind: OverrideScopeKind, scopeId: string): boolean;
  submit(candidate: ProactiveCandidate): ProactiveSubmitResult;
  confirmDesktopDelivery(ledgerId: string, delivered: boolean): void;
  sanitizeText(raw: string): string;
  registerTelegramRequest(requestId: string, chatId: string): void;
  canSurfacePresence(composedAtMs: number, text: string): boolean;
  generateBriefing(options?: {
    kind?: BriefingKind | undefined;
    force?: boolean | undefined;
    deliver?: boolean | undefined;
  }): Promise<Briefing>;
  drainDue(): Promise<Briefing[]>;
  flushDeliveries(): Promise<void>;
};

declare module '../../runtime/module.js' {
  interface ModuleApis {
    proactivity: ProactivityApi;
  }
}
