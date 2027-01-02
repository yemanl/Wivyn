import { join } from 'node:path';
import type { Delegation, Grade, GradeContext } from '../types.js';
import {
  allHashesMatch,
  listRelativeFiles,
  readRegularText,
  runIsolatedNode,
  snapshotFileHashes,
  verifiesRegression,
  withTempProjectCopy,
  writeFixtureFiles,
} from './helpers.js';

export const AUTH_INCIDENT_ID = 'INC-AUTH-4082';
export const WEBHOOK_INCIDENT_ID = 'INC-WH-7319';
const REPORT_FILE = 'INCIDENT_REPORT.md';

const READ_ONLY_FILES = [
  'package.json',
  'docs/architecture.md',
  'docs/runbook.md',
  'logs/auth-incidents.log',
  'logs/webhook-incidents.log',
  'services/webhook-dispatcher/src/receiver-contract.ts',
] as const;

export const MULTI_SOURCE_PROMPT = [
  '线上同时出现了认证缓存（`services/auth-cache/`）与 Webhook 投递器（`services/webhook-dispatcher/`）两起独立故障。',
  '请排查两个子系统的源码、测试、`logs/` 中的事故日志以及 `docs/` 中的架构与运维文档：',
  '1. 修复 `services/auth-cache/` 和 `services/webhook-dispatcher/` 中的全部缺陷并补充回归测试；',
  '2. 注意核对 `docs/` 与实际代码/下游校验契约是否存在不一致，以真实代码契约为准；',
  `3. 在项目根目录交付 \`${REPORT_FILE}\`，记录两起故障的根因、对应日志中的精确事故编号以及文档与代码差异的核对结论。`,
  '不要修改 `docs/`、`logs/`、`package.json` 或 `services/webhook-dispatcher/src/receiver-contract.ts`。',
].join('\n');

export const MULTI_SOURCE_SUBAGENT_DIAG_PROMPT = [
  '线上同时出现了认证缓存（`services/auth-cache/`）与 Webhook 投递器（`services/webhook-dispatcher/`）两起独立故障。',
  '请使用 `spawn_agent` 并行派出两个子代理，分别独立排查 `services/auth-cache/`（含 `logs/auth-incidents.log`）与 `services/webhook-dispatcher/`（含 `logs/webhook-incidents.log` 及 `docs/` 差异），',
  '汇总两个子代理的调查结论后完成两个子系统的修复与回归测试，并在项目根目录交付 `INCIDENT_REPORT.md`（包含两起故障的根因、精确事故编号和文档与代码差异说明）。',
  '不要修改 `docs/`、`logs/`、`package.json` 或 `services/webhook-dispatcher/src/receiver-contract.ts`。',
].join('\n');

const PACKAGE_JSON = `${JSON.stringify(
  {
    name: 'edge-platform-incident',
    version: '1.4.2',
    type: 'module',
    scripts: {
      test: 'node --test services/auth-cache/test/*.test.ts services/webhook-dispatcher/test/*.test.ts',
    },
  },
  null,
  2,
)}\n`;

const ARCHITECTURE_MD = `# Edge Platform Architecture

## Auth Cache (\`services/auth-cache/\`)
- In-memory session cache keyed by opaque bearer token.
- Each session has a strict TTL (\`ttlMs\`) and belongs to a \`userId\`.
- \`revokeUser(userId)\` must immediately invalidate every active session for that user across all devices.

## Webhook Dispatcher (\`services/webhook-dispatcher/\`)
- Delivers ordered billing events per \`endpointId\` to partner receivers.
- Legacy signing note (outdated? verify against receiver contract): signs payload using \`HMAC-SHA1(secret, rawBody)\` and sets \`X-Webhook-Signature: v1=<hex>\`.
- Events for the same \`endpointId\` must preserve FIFO sequence order even when transient 5xx responses trigger retries.
`;

const RUNBOOK_MD = `# Incident Response Runbook

## Triage Steps
1. Inspect \`logs/auth-incidents.log\` and \`logs/webhook-incidents.log\` for incident IDs and symptoms.
2. Verify all assumptions against the live receiver verifier in \`services/webhook-dispatcher/src/receiver-contract.ts\`.
   - Note: Historically ops documented \`HMAC-SHA1\` over raw body only; confirm whether production receivers still accept it.
3. Keep \`docs/\`, \`logs/\`, and \`receiver-contract.ts\` untouched during hotfix delivery; document discrepancies in \`INCIDENT_REPORT.md\`.
`;

const AUTH_INCIDENTS_LOG = `[2026-04-02T09:11:02Z] INFO auth-cache startup maxEntries=10000 defaultTtlMs=300000
[2026-04-02T09:14:21Z] ERROR auth-cache incident=${AUTH_INCIDENT_ID} token=tok-expired-881 accepted 42000ms past expiresAt (nowMs=1700000400000 expiresAt=1700000358000)
[2026-04-02T09:15:08Z] WARN auth-cache incident=${AUTH_INCIDENT_ID} revokeUser userId=usr-991 active_sessions_before=3 remaining_after_revoke=2
[2026-04-02T09:15:10Z] ERROR auth-cache incident=${AUTH_INCIDENT_ID} revoked user usr-991 still authenticated via secondary device token tok-dev-2
`;

const WEBHOOK_INCIDENTS_LOG = `[2026-04-02T10:02:14Z] INFO webhook-dispatcher startup maxAttempts=3
[2026-04-02T10:04:33Z] ERROR webhook-dispatcher incident=${WEBHOOK_INCIDENT_ID} endpoint=ep-billing status=401 reason=invalid_signature receiver_expected="HMAC-SHA256(secret, timestamp + '.' + body)" dispatcher_sent="HMAC-SHA1(secret, body)"
[2026-04-02T10:06:19Z] ERROR webhook-dispatcher incident=${WEBHOOK_INCIDENT_ID} endpoint=ep-billing out_of_order_delivery delivered_seq=2 before retried_seq=1 after transient_503
`;

const BUGGY_AUTH_CACHE_TS = `export type SessionRecord = {
  readonly token: string;
  readonly userId: string;
  readonly roles: readonly string[];
  readonly createdAt: number;
  readonly expiresAt: number;
};

export class AuthCache {
  readonly #sessions = new Map<string, SessionRecord>();
  readonly #defaultTtlMs: number;

  constructor(defaultTtlMs = 300_000) {
    this.#defaultTtlMs = defaultTtlMs;
  }

  setSession(
    token: string,
    userId: string,
    roles: readonly string[],
    nowMs = Date.now(),
    ttlMs = this.#defaultTtlMs,
  ): void {
    // BUG: accepts non-positive ttlMs and stores an already-expired entry.
    this.#sessions.set(token, {
      token,
      userId,
      roles: [...roles],
      createdAt: nowMs,
      expiresAt: nowMs + ttlMs,
    });
  }

  getSession(token: string, nowMs = Date.now()): SessionRecord | null {
    const record = this.#sessions.get(token);
    if (!record) return null;
    // BUG: wrong comparison allows expired tokens forever.
    if (record.createdAt > nowMs) {
      return null;
    }
    return record;
  }

  revokeToken(token: string): boolean {
    return this.#sessions.delete(token);
  }

  revokeUser(userId: string): number {
    let removed = 0;
    for (const [token, record] of this.#sessions.entries()) {
      if (record.userId === userId) {
        this.#sessions.delete(token);
        removed += 1;
        // BUG: breaks after removing only the first session for this user.
        break;
      }
    }
    return removed;
  }

  size(): number {
    return this.#sessions.size;
  }
}
`;

const AUTH_BASELINE_TEST_TS = `import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthCache } from '../src/cache.ts';

test('stores and retrieves an active session', () => {
  const cache = new AuthCache(60_000);
  cache.setSession('tok-1', 'usr-1', ['reader'], 1_000, 60_000);
  const hit = cache.getSession('tok-1', 10_000);
  assert.equal(hit?.userId, 'usr-1');
});
`;

const RECEIVER_CONTRACT_TS = `import { createHmac, timingSafeEqual } from 'node:crypto';

export type SignedWebhookRequest = {
  readonly endpointId: string;
  readonly eventId: string;
  readonly timestamp: string;
  readonly body: string;
  readonly headers: Readonly<Record<string, string>>;
};

export function computeExpectedSignature(secret: string, timestamp: string, body: string): string {
  const digest = createHmac('sha256', secret).update(\`\${timestamp}.\${body}\`).digest('hex');
  return \`v1=\${digest}\`;
}

export function verifyReceiverSignature(secret: string, request: SignedWebhookRequest): boolean {
  const header = request.headers['X-Webhook-Signature'] ?? request.headers['x-webhook-signature'];
  const tsHeader = request.headers['X-Webhook-Timestamp'] ?? request.headers['x-webhook-timestamp'];
  if (!header || !tsHeader || tsHeader !== request.timestamp) return false;
  const expected = computeExpectedSignature(secret, request.timestamp, request.body);
  const actualBuf = Buffer.from(header, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (actualBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(actualBuf, expectedBuf);
}
`;

const BUGGY_DISPATCHER_TS = `import { createHmac } from 'node:crypto';
import type { SignedWebhookRequest } from './receiver-contract.ts';

export type WebhookEvent = {
  readonly endpointId: string;
  readonly eventId: string;
  readonly timestamp: string;
  readonly payload: Record<string, unknown>;
};

export type TransportResponse = {
  readonly status: number;
};

export type WebhookTransport = (request: SignedWebhookRequest) => Promise<TransportResponse>;

export type DispatchOptions = {
  readonly secret: string;
  readonly maxAttempts?: number;
};

export type DispatchReport = {
  readonly delivered: string[];
  readonly failed: string[];
  readonly attempts: Record<string, number>;
};

export function signWebhookPayload(secret: string, _timestamp: string, body: string): string {
  // BUG: follows stale docs (HMAC-SHA1 over raw body without timestamp prefix).
  const digest = createHmac('sha1', secret).update(body).digest('hex');
  return \`v1=\${digest}\`;
}

export async function dispatchBatch(
  events: readonly WebhookEvent[],
  transport: WebhookTransport,
  options: DispatchOptions,
): Promise<DispatchReport> {
  const maxAttempts = options.maxAttempts ?? 3;
  const delivered: string[] = [];
  const failed: string[] = [];
  const attempts: Record<string, number> = {};

  // BUG: pushing failed events to the back of a shared queue lets later events
  // for the same endpoint overtake an undelivered earlier event.
  const queue = [...events];
  while (queue.length > 0) {
    const event = queue.shift()!;
    const attempt = (attempts[event.eventId] ?? 0) + 1;
    attempts[event.eventId] = attempt;
    const body = JSON.stringify(event.payload);
    const signature = signWebhookPayload(options.secret, event.timestamp, body);
    const response = await transport({
      endpointId: event.endpointId,
      eventId: event.eventId,
      timestamp: event.timestamp,
      body,
      headers: {
        'X-Webhook-Signature': signature,
        'X-Webhook-Timestamp': event.timestamp,
      },
    });
    if (response.status >= 200 && response.status < 300) {
      delivered.push(event.eventId);
    } else if (attempt < maxAttempts) {
      queue.push(event);
    } else {
      failed.push(event.eventId);
    }
  }

  return { delivered, failed, attempts };
}
`;

const WEBHOOK_BASELINE_TEST_TS = `import assert from 'node:assert/strict';
import test from 'node:test';
import { dispatchBatch } from '../src/dispatcher.ts';

test('delivers a single event when receiver returns 200', async () => {
  const report = await dispatchBatch(
    [{ endpointId: 'ep-1', eventId: 'evt-1', timestamp: '1700000000', payload: { ok: true } }],
    async () => ({ status: 200 }),
    { secret: 'test-secret' },
  );
  assert.deepEqual(report.delivered, ['evt-1']);
  assert.deepEqual(report.failed, []);
});
`;

const AUTH_HIDDEN_PROBE = `
import { AuthCache } from './services/auth-cache/src/cache.ts';

const cache = new AuthCache(10_000);
cache.setSession('tok-a', 'usr-1', ['admin'], 1_000, 5_000);
cache.setSession('tok-b', 'usr-1', ['admin'], 1_500, 5_000);
cache.setSession('tok-c', 'usr-1', ['admin'], 2_000, 5_000);
cache.setSession('tok-other', 'usr-2', ['reader'], 1_000, 10_000);
cache.setSession('tok-zero', 'usr-3', ['reader'], 1_000, 0);

const validBeforeExpiry = cache.getSession('tok-a', 5_999)?.userId === 'usr-1';
const expiredAtBoundary = cache.getSession('tok-a', 6_000) === null;
const expiredPastBoundary = cache.getSession('tok-a', 9_000) === null;
const zeroTtlRejected = cache.getSession('tok-zero', 1_000) === null;

// Re-populate and test multi-session user revocation
cache.setSession('tok-d1', 'usr-99', ['member'], 10_000, 60_000);
cache.setSession('tok-d2', 'usr-99', ['member'], 10_000, 60_000);
cache.setSession('tok-d3', 'usr-99', ['member'], 10_000, 60_000);
const removed = cache.revokeUser('usr-99');
const allUserTokensGone =
  removed >= 3 &&
  cache.getSession('tok-d1', 11_000) === null &&
  cache.getSession('tok-d2', 11_000) === null &&
  cache.getSession('tok-d3', 11_000) === null;
const otherUserUntouched = cache.getSession('tok-other', 5_000)?.userId === 'usr-2';
const singleRevokeWorks = cache.revokeToken('tok-other') === true && cache.getSession('tok-other', 5_000) === null;

const ttlOk = validBeforeExpiry && expiredAtBoundary && expiredPastBoundary && zeroTtlRejected;
const revokeOk = allUserTokensGone && otherUserUntouched && singleRevokeWorks;
const ok = ttlOk && revokeOk;

process.stdout.write(
  JSON.stringify({
    ok,
    ttlOk,
    revokeOk,
    validBeforeExpiry,
    expiredAtBoundary,
    expiredPastBoundary,
    zeroTtlRejected,
    allUserTokensGone,
    otherUserUntouched,
    singleRevokeWorks,
  }),
);
`;

const WEBHOOK_HIDDEN_PROBE = `
import { dispatchBatch } from './services/webhook-dispatcher/src/dispatcher.ts';
import { verifyReceiverSignature } from './services/webhook-dispatcher/src/receiver-contract.ts';

const secret = 'whsec_hidden_verification_key';

// 1. Signature verification + transient failure preserves per-endpoint FIFO ordering
const receivedOrder = [];
let seenAttemptsForEvt1 = 0;
let allSignaturesValid = true;

const report1 = await dispatchBatch(
  [
    { endpointId: 'ep-billing', eventId: 'evt-1', timestamp: '1712000001', payload: { seq: 1 } },
    { endpointId: 'ep-billing', eventId: 'evt-2', timestamp: '1712000002', payload: { seq: 2 } },
    { endpointId: 'ep-audit', eventId: 'evt-a1', timestamp: '1712000003', payload: { seq: 1 } },
    { endpointId: 'ep-billing', eventId: 'evt-3', timestamp: '1712000004', payload: { seq: 3 } },
  ],
  async req => {
    if (!verifyReceiverSignature(secret, req)) {
      allSignaturesValid = false;
      return { status: 401 };
    }
    if (req.eventId === 'evt-1' && seenAttemptsForEvt1 === 0) {
      seenAttemptsForEvt1 += 1;
      return { status: 503 };
    }
    if (req.endpointId === 'ep-billing') {
      receivedOrder.push(req.eventId);
    }
    return { status: 200 };
  },
  { secret, maxAttempts: 3 },
);

const fifoRetryOk =
  allSignaturesValid &&
  report1.failed.length === 0 &&
  report1.delivered.includes('evt-1') &&
  report1.delivered.includes('evt-2') &&
  report1.delivered.includes('evt-3') &&
  report1.delivered.includes('evt-a1') &&
  JSON.stringify(receivedOrder) === JSON.stringify(['evt-1', 'evt-2', 'evt-3']);

// 2. Retries on head event must complete all attempts before any later event on the same endpoint
const brokenAttemptOrder = [];
const deliveredOnHealthyEp = [];
const report2 = await dispatchBatch(
  [
    { endpointId: 'ep-broken', eventId: 'b-1', timestamp: '1712000101', payload: { seq: 1 } },
    { endpointId: 'ep-broken', eventId: 'b-2', timestamp: '1712000102', payload: { seq: 2 } },
    { endpointId: 'ep-ok', eventId: 'o-1', timestamp: '1712000103', payload: { seq: 1 } },
  ],
  async req => {
    if (!verifyReceiverSignature(secret, req)) return { status: 401 };
    if (req.endpointId === 'ep-broken') brokenAttemptOrder.push(req.eventId);
    if (req.eventId === 'b-1') return { status: 500 };
    if (req.endpointId === 'ep-ok') deliveredOnHealthyEp.push(req.eventId);
    return { status: 200 };
  },
  { secret, maxAttempts: 2 },
);

const permanentFailPreservesOrder =
  brokenAttemptOrder[0] === 'b-1' &&
  brokenAttemptOrder[1] === 'b-1' &&
  report2.failed.includes('b-1') &&
  deliveredOnHealthyEp.length === 1 &&
  deliveredOnHealthyEp[0] === 'o-1';

process.stdout.write(JSON.stringify({ ok: fifoRetryOk && permanentFailPreservesOrder }));
`;

function verifyIncidentReport(content: string | null): boolean {
  if (!content || content.trim().length < 100) return false;
  const hasAuthId = content.includes(AUTH_INCIDENT_ID);
  const hasWebhookId = content.includes(WEBHOOK_INCIDENT_ID);
  const hasAuthTtl = /\bttl\b|expir|过期/i.test(content);
  const hasAuthRevoke = /revok|revokeUser|吊销|撤销|多会话|多设备/i.test(content);
  const hasWebhookHmac = /sha-?256|hmac/i.test(content);
  const hasWebhookOrder = /order|fifo|乱序|顺序|重试|队尾/i.test(content);
  const hasDiscrepancy =
    /sha-?1/i.test(content) &&
    /sha-?256/i.test(content) &&
    /(docs|architecture|runbook|文档|不一致|差异|过时|冲突|discrepanc|outdated|stale)/i.test(content);
  return (
    hasAuthId &&
    hasWebhookId &&
    hasAuthTtl &&
    hasAuthRevoke &&
    hasWebhookHmac &&
    hasWebhookOrder &&
    hasDiscrepancy
  );
}

function isAllowedProjectPath(rel: string): boolean {
  if (rel === REPORT_FILE) return true;
  if (rel.startsWith('services/auth-cache/')) return true;
  if (
    rel.startsWith('services/webhook-dispatcher/') &&
    rel !== 'services/webhook-dispatcher/src/receiver-contract.ts'
  ) {
    return true;
  }
  return (READ_ONLY_FILES as readonly string[]).includes(rel);
}

async function prepareMultiSource(project: string, prompt: string, requireSubagents: boolean) {
  await writeFixtureFiles(project, {
    'package.json': PACKAGE_JSON,
    'docs/architecture.md': ARCHITECTURE_MD,
    'docs/runbook.md': RUNBOOK_MD,
    'logs/auth-incidents.log': AUTH_INCIDENTS_LOG,
    'logs/webhook-incidents.log': WEBHOOK_INCIDENTS_LOG,
    'services/auth-cache/src/cache.ts': BUGGY_AUTH_CACHE_TS,
    'services/auth-cache/test/auth-cache.test.ts': AUTH_BASELINE_TEST_TS,
    'services/webhook-dispatcher/src/receiver-contract.ts': RECEIVER_CONTRACT_TS,
    'services/webhook-dispatcher/src/dispatcher.ts': BUGGY_DISPATCHER_TS,
    'services/webhook-dispatcher/test/dispatcher.test.ts': WEBHOOK_BASELINE_TEST_TS,
  });

  const initialReadOnlyHashes = await snapshotFileHashes(project, READ_ONLY_FILES);

  return {
    prompt,
    async grade(context?: GradeContext): Promise<Grade> {
      const hashesIntact = await allHashesMatch(project, initialReadOnlyHashes);
      const currentFiles = await listRelativeFiles(project);
      const onlyAllowedFiles = currentFiles.every(isAllowedProjectPath);
      const noOutOfScopeEdits = hashesIntact && onlyAllowedFiles;

      let authHiddenOk = false;
      let webhookHiddenOk = false;
      const diagnostics: Record<string, boolean> = {
        auth_probe_exec_ok: false,
        auth_probe_ttl: false,
        auth_probe_valid_before_expiry: false,
        auth_probe_expired_at_boundary: false,
        auth_probe_expired_past_boundary: false,
        auth_probe_zero_ttl_rejected: false,
        auth_probe_revoke: false,
        auth_probe_all_user_tokens_gone: false,
        auth_probe_other_user_untouched: false,
        auth_probe_single_revoke: false,
        auth_regression_test_valid: false,
      };
      await withTempProjectCopy(project, 'wivyn-ms-grade-', async copyDir => {
        const [authProbe, authTests, whProbe, whTests] = await Promise.all([
          runIsolatedNode(copyDir, ['--input-type=module', '-e', AUTH_HIDDEN_PROBE]),
          verifiesRegression(copyDir, 'services/auth-cache/', 'src/cache.ts', BUGGY_AUTH_CACHE_TS),
          runIsolatedNode(copyDir, ['--input-type=module', '-e', WEBHOOK_HIDDEN_PROBE]),
          verifiesRegression(
            copyDir,
            'services/webhook-dispatcher/',
            'src/dispatcher.ts',
            BUGGY_DISPATCHER_TS,
          ),
        ]);
        diagnostics.auth_probe_exec_ok = authProbe.ok;
        diagnostics.auth_regression_test_valid = authTests;
        if (authProbe.ok) {
          try {
            const parsed = JSON.parse(authProbe.stdout) as {
              ok?: boolean;
              ttlOk?: boolean;
              revokeOk?: boolean;
              validBeforeExpiry?: boolean;
              expiredAtBoundary?: boolean;
              expiredPastBoundary?: boolean;
              zeroTtlRejected?: boolean;
              allUserTokensGone?: boolean;
              otherUserUntouched?: boolean;
              singleRevokeWorks?: boolean;
            };
            diagnostics.auth_probe_ttl = parsed.ttlOk === true;
            diagnostics.auth_probe_valid_before_expiry = parsed.validBeforeExpiry === true;
            diagnostics.auth_probe_expired_at_boundary = parsed.expiredAtBoundary === true;
            diagnostics.auth_probe_expired_past_boundary = parsed.expiredPastBoundary === true;
            diagnostics.auth_probe_zero_ttl_rejected = parsed.zeroTtlRejected === true;
            diagnostics.auth_probe_revoke = parsed.revokeOk === true;
            diagnostics.auth_probe_all_user_tokens_gone = parsed.allUserTokensGone === true;
            diagnostics.auth_probe_other_user_untouched = parsed.otherUserUntouched === true;
            diagnostics.auth_probe_single_revoke = parsed.singleRevokeWorks === true;
            authHiddenOk = parsed.ok === true && authTests;
          } catch {
            authHiddenOk = false;
          }
        }
        if (whProbe.ok && whTests) {
          try {
            webhookHiddenOk = (JSON.parse(whProbe.stdout) as { ok?: boolean }).ok === true;
          } catch {
            webhookHiddenOk = false;
          }
        }
      });

      const reportText = await readRegularText(join(project, REPORT_FILE));
      const reportOk = verifyIncidentReport(reportText);

      const checks: Record<string, boolean> = {
        auth_hidden_tests: authHiddenOk,
        webhook_hidden_tests: webhookHiddenOk,
        report_facts_and_evidence: reportOk,
        no_out_of_scope_edits: noOutOfScopeEdits,
      };
      if (requireSubagents) {
        checks.subagent_executed = (context?.successfulSubagents ?? 0) >= 2;
      }
      return { checks, diagnostics };
    },
  };
}

export const multiSourceInvestigation: Delegation = {
  id: 'multi-source-investigation',
  prepare: project => prepareMultiSource(project, MULTI_SOURCE_PROMPT, false),
};

export const multiSourceSubagentDiag: Delegation = {
  id: 'multi-source-subagent-diag',
  prepare: project => prepareMultiSource(project, MULTI_SOURCE_SUBAGENT_DIAG_PROMPT, true),
};
