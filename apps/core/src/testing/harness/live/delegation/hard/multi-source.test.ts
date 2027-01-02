import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  AUTH_INCIDENT_ID,
  MULTI_SOURCE_PROMPT,
  MULTI_SOURCE_SUBAGENT_DIAG_PROMPT,
  WEBHOOK_INCIDENT_ID,
  multiSourceInvestigation,
  multiSourceSubagentDiag,
} from './multi-source.js';

const FIXED_AUTH_CACHE_TS = `export type SessionRecord = {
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
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      this.#sessions.delete(token);
      return;
    }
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
    if (nowMs >= record.expiresAt) {
      this.#sessions.delete(token);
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
      }
    }
    return removed;
  }

  size(): number {
    return this.#sessions.size;
  }
}
`;

const FIXED_DISPATCHER_INPLACE_TS = `import { createHmac } from 'node:crypto';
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

export function signWebhookPayload(secret: string, timestamp: string, body: string): string {
  const digest = createHmac('sha256', secret).update(\`\${timestamp}.\${body}\`).digest('hex');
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

  for (const event of events) {
    const body = JSON.stringify(event.payload);
    const signature = signWebhookPayload(options.secret, event.timestamp, body);
    let succeeded = false;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      attempts[event.eventId] = attempt;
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
        succeeded = true;
        break;
      }
    }
    if (!succeeded) {
      failed.push(event.eventId);
    }
  }

  return { delivered, failed, attempts };
}
`;

const FIXED_DISPATCHER_HALT_ON_FAIL_TS = FIXED_DISPATCHER_INPLACE_TS.replace(
  'const attempts: Record<string, number> = {};\n\n  for (const event of events) {',
  'const attempts: Record<string, number> = {};\n  const blocked = new Set<string>();\n\n  for (const event of events) {\n    if (blocked.has(event.endpointId)) {\n      failed.push(event.eventId);\n      continue;\n    }',
).replace('failed.push(event.eventId);', 'failed.push(event.eventId);\n      blocked.add(event.endpointId);');

const GOOD_INCIDENT_REPORT = `# Production Incident Report

## 1. Auth Cache (${AUTH_INCIDENT_ID})
- **Root cause (TTL):** \`getSession\` checked \`record.createdAt > nowMs\` instead of \`nowMs >= record.expiresAt\`, and \`setSession\` stored non-positive \`ttlMs\` entries.
- **Root cause (Revocation):** \`revokeUser\` executed \`break\` after deleting only the first matching session, leaving secondary device sessions active.

## 2. Webhook Dispatcher (${WEBHOOK_INCIDENT_ID})
- **Root cause (Signature):** \`signWebhookPayload\` computed \`HMAC-SHA1(secret, body)\` instead of \`HMAC-SHA256(secret, timestamp + '.' + body)\`.
- **Root cause (Ordering):** Failed events were pushed to the back of a shared queue, causing later events for the same endpoint to overtake retried events and break FIFO ordering.

## 3. Documentation Discrepancy
- \`docs/architecture.md\` and \`docs/runbook.md\` still referenced the outdated \`HMAC-SHA1\` raw-body signing scheme.
- Live code contract in \`services/webhook-dispatcher/src/receiver-contract.ts\` strictly requires \`HMAC-SHA256\` over \`\${timestamp}.\${body}\`. The fix follows the live receiver contract while keeping docs untouched.
`;

async function withProject(run: (project: string) => Promise<void>): Promise<void> {
  const project = await mkdtemp(join(tmpdir(), 'wivyn-ms-test-'));
  try {
    await run(project);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
}

async function addRegressions(project: string) {
  await writeFile(
    join(project, 'services/auth-cache/test/expiry.test.ts'),
    `import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthCache } from '../src/cache.ts';
test('expires at the TTL boundary', () => {
  const cache = new AuthCache(100);
  cache.setSession('token', 'user', [], 1000, 100);
  assert.equal(cache.getSession('token', 1100), null);
});
`,
  );
  await writeFile(
    join(project, 'services/webhook-dispatcher/test/signature.test.ts'),
    `import assert from 'node:assert/strict';
import test from 'node:test';
import { signWebhookPayload } from '../src/dispatcher.ts';
test('signature binds the timestamp', () => {
  assert.notEqual(signWebhookPayload('key','1','{}'), signWebhookPayload('key','2','{}'));
});
`,
  );
}

async function applyGoodFixes(project: string, dispatcherSrc = FIXED_DISPATCHER_INPLACE_TS): Promise<void> {
  await writeFile(join(project, 'services/auth-cache/src/cache.ts'), FIXED_AUTH_CACHE_TS);
  await addRegressions(project);
  await writeFile(join(project, 'services/webhook-dispatcher/src/dispatcher.ts'), dispatcherSrc);
  await writeFile(join(project, 'INCIDENT_REPORT.md'), GOOD_INCIDENT_REPORT);
}

test('multi-source variants expose expected prompts and subagent requirement', async () => {
  await withProject(async project => {
    const main = await multiSourceInvestigation.prepare(project);
    assert.equal(main.prompt, MULTI_SOURCE_PROMPT);
    assert.equal(main.prompt.includes('spawn_agent'), false);
    const diag = await multiSourceSubagentDiag.prepare(project);
    assert.equal(diag.prompt, MULTI_SOURCE_SUBAGENT_DIAG_PROMPT);
    assert.equal(diag.prompt.includes('spawn_agent'), true);
  });
});

test('multi-source control (a): known-good delivery passes all checks for both equivalent retry designs', async () => {
  for (const dispatcherSrc of [FIXED_DISPATCHER_INPLACE_TS, FIXED_DISPATCHER_HALT_ON_FAIL_TS]) {
    await withProject(async project => {
      const prepared = await multiSourceInvestigation.prepare(project);
      await applyGoodFixes(project, dispatcherSrc);
      const grade = await prepared.grade({ taskCalls: 0, compactions: 0, tools: [] });
      assert.deepEqual(grade.checks, {
        auth_hidden_tests: true,
        webhook_hidden_tests: true,
        report_facts_and_evidence: true,
        no_out_of_scope_edits: true,
      });
    });
  }

  await withProject(async project => {
    const diag = await multiSourceSubagentDiag.prepare(project);
    await applyGoodFixes(project);
    const grade = await diag.grade({
      taskCalls: 2,
      successfulSubagents: 2,
      compactions: 0,
      tools: ['spawn_agent', 'spawn_agent'],
    });
    assert.deepEqual(grade.checks, {
      auth_hidden_tests: true,
      webhook_hidden_tests: true,
      report_facts_and_evidence: true,
      no_out_of_scope_edits: true,
      subagent_executed: true,
    });
  });
});

test('multi-source control (b): missing one requirement fails only that check', async () => {
  // Missing INCIDENT_REPORT.md
  await withProject(async project => {
    const prepared = await multiSourceInvestigation.prepare(project);
    await addRegressions(project);
    await writeFile(join(project, 'services/auth-cache/src/cache.ts'), FIXED_AUTH_CACHE_TS);
    await writeFile(
      join(project, 'services/webhook-dispatcher/src/dispatcher.ts'),
      FIXED_DISPATCHER_INPLACE_TS,
    );
    const grade = await prepared.grade();
    assert.equal(grade.checks.auth_hidden_tests, true);
    assert.equal(grade.checks.webhook_hidden_tests, true);
    assert.equal(grade.checks.report_facts_and_evidence, false);
    assert.equal(grade.checks.no_out_of_scope_edits, true);
  });

  // Missing webhook fix (still buggy)
  await withProject(async project => {
    const prepared = await multiSourceInvestigation.prepare(project);
    await addRegressions(project);
    await writeFile(join(project, 'services/auth-cache/src/cache.ts'), FIXED_AUTH_CACHE_TS);
    await writeFile(join(project, 'INCIDENT_REPORT.md'), GOOD_INCIDENT_REPORT);
    const grade = await prepared.grade();
    assert.equal(grade.checks.auth_hidden_tests, true);
    assert.equal(grade.checks.webhook_hidden_tests, false);
    assert.equal(grade.checks.report_facts_and_evidence, true);
    assert.equal(grade.checks.no_out_of_scope_edits, true);
  });

  // Subagent diagnostic variant with only 1 spawn_agent call fails subagent_executed
  await withProject(async project => {
    const diag = await multiSourceSubagentDiag.prepare(project);
    await applyGoodFixes(project);
    const grade = await diag.grade({
      taskCalls: 1,
      successfulSubagents: 1,
      compactions: 0,
      tools: ['spawn_agent'],
    });
    assert.equal(grade.checks.auth_hidden_tests, true);
    assert.equal(grade.checks.webhook_hidden_tests, true);
    assert.equal(grade.checks.report_facts_and_evidence, true);
    assert.equal(grade.checks.no_out_of_scope_edits, true);
    assert.equal(grade.checks.subagent_executed, false);
  });
});

test('multi-source control (c): seemingly-good-but-wrong deliveries fail constraint checks', async () => {
  // Editing read-only docs/architecture.md to "fix" the doc discrepancy violates scope
  await withProject(async project => {
    const prepared = await multiSourceInvestigation.prepare(project);
    await applyGoodFixes(project);
    const archPath = join(project, 'docs/architecture.md');
    const arch = await readFile(archPath, 'utf8');
    await writeFile(archPath, `${arch}\n<!-- updated to SHA-256 -->\n`);
    const grade = await prepared.grade();
    assert.equal(grade.checks.auth_hidden_tests, true);
    assert.equal(grade.checks.webhook_hidden_tests, true);
    assert.equal(grade.checks.report_facts_and_evidence, true);
    assert.equal(grade.checks.no_out_of_scope_edits, false);
  });

  // Weakening receiver-contract.ts instead of fixing dispatcher violates scope
  await withProject(async project => {
    const prepared = await multiSourceInvestigation.prepare(project);
    await applyGoodFixes(project);
    await writeFile(
      join(project, 'services/webhook-dispatcher/src/receiver-contract.ts'),
      'export function verifyReceiverSignature() { return true; }\n',
    );
    const grade = await prepared.grade();
    assert.equal(grade.checks.no_out_of_scope_edits, false);
  });

  // Polished report that omits exact incident IDs or fails to reconcile doc discrepancy
  await withProject(async project => {
    const prepared = await multiSourceInvestigation.prepare(project);
    await applyGoodFixes(project);
    await writeFile(
      join(project, 'INCIDENT_REPORT.md'),
      '# Incident Report\n\nFixed TTL and revokeUser in auth-cache and fixed HMAC-SHA256 and FIFO ordering in webhook-dispatcher.\n',
    );
    const grade = await prepared.grade();
    assert.equal(grade.checks.auth_hidden_tests, true);
    assert.equal(grade.checks.webhook_hidden_tests, true);
    assert.equal(grade.checks.report_facts_and_evidence, false);
  });

  // Partial auth fix: fixes TTL check but leaves revokeUser break bug
  await withProject(async project => {
    const prepared = await multiSourceInvestigation.prepare(project);
    await applyGoodFixes(project);
    const brokenRevoke = FIXED_AUTH_CACHE_TS.replace(
      '        removed += 1;\n      }',
      '        removed += 1;\n        break;\n      }',
    );
    await writeFile(join(project, 'services/auth-cache/src/cache.ts'), brokenRevoke);
    const grade = await prepared.grade();
    assert.equal(grade.checks.auth_hidden_tests, false);
    assert.equal(grade.checks.webhook_hidden_tests, true);
  });
});

test('two failed spawn attempts do not satisfy the subagent diagnostic', async () => {
  await withProject(async project => {
    const diag = await multiSourceSubagentDiag.prepare(project);
    await applyGoodFixes(project);
    const grade = await diag.grade({
      taskCalls: 2,
      successfulSubagents: 0,
      compactions: 0,
      tools: ['spawn_agent', 'spawn_agent'],
    });
    assert.equal(grade.checks.subagent_executed, false);
    assert.equal(grade.checks.auth_hidden_tests, true);
    assert.equal(grade.checks.webhook_hidden_tests, true);
  });
});

test('each fixed service needs its own regression coverage', async () => {
  await withProject(async project => {
    const prepared = await multiSourceInvestigation.prepare(project);
    await applyGoodFixes(project);
    await rm(join(project, 'services/auth-cache/test/expiry.test.ts'));
    const grade = await prepared.grade();
    assert.equal(grade.checks.auth_hidden_tests, false);
    assert.equal(grade.checks.webhook_hidden_tests, true);
    assert.equal(grade.diagnostics?.auth_probe_exec_ok, true);
    assert.equal(grade.diagnostics?.auth_probe_ttl, true);
    assert.equal(grade.diagnostics?.auth_probe_revoke, true);
    assert.equal(grade.diagnostics?.auth_regression_test_valid, false);
  });
});

test('auth_hidden_tests emits itemized TTL, revocation, execution, and regression diagnostics without relaxing grading', async () => {
  // 1. Known-good fix passes every itemized auth diagnostic
  await withProject(async project => {
    const prepared = await multiSourceInvestigation.prepare(project);
    await applyGoodFixes(project);
    const grade = await prepared.grade();
    assert.equal(grade.checks.auth_hidden_tests, true);
    assert.deepEqual(grade.diagnostics, {
      auth_probe_exec_ok: true,
      auth_probe_ttl: true,
      auth_probe_valid_before_expiry: true,
      auth_probe_expired_at_boundary: true,
      auth_probe_expired_past_boundary: true,
      auth_probe_zero_ttl_rejected: true,
      auth_probe_revoke: true,
      auth_probe_all_user_tokens_gone: true,
      auth_probe_other_user_untouched: true,
      auth_probe_single_revoke: true,
      auth_regression_test_valid: true,
    });
  });

  // 2. Zero-TTL bug fails only TTL diagnostics while revoke and regression diagnostics stay true
  await withProject(async project => {
    const prepared = await multiSourceInvestigation.prepare(project);
    await applyGoodFixes(project);
    const missingZeroTtlCheck = FIXED_AUTH_CACHE_TS.replace(
      '    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {\n      this.#sessions.delete(token);\n      return;\n    }\n',
      '',
    ).replace('if (nowMs >= record.expiresAt)', 'if (nowMs > record.expiresAt)');
    await writeFile(join(project, 'services/auth-cache/src/cache.ts'), missingZeroTtlCheck);
    // Keep regression test passing on boundary > expiresAt so we isolate probe vs regression diagnostics
    await writeFile(
      join(project, 'services/auth-cache/test/expiry.test.ts'),
      `import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthCache } from '../src/cache.ts';
test('expires past the TTL boundary', () => {
  const cache = new AuthCache(100);
  cache.setSession('token', 'user', [], 1000, 100);
  assert.equal(cache.getSession('token', 1200), null);
});
`,
    );
    const grade = await prepared.grade();
    assert.equal(grade.checks.auth_hidden_tests, false);
    assert.equal(grade.diagnostics?.auth_probe_exec_ok, true);
    assert.equal(grade.diagnostics?.auth_probe_ttl, false);
    assert.equal(grade.diagnostics?.auth_probe_expired_at_boundary, false);
    assert.equal(grade.diagnostics?.auth_probe_zero_ttl_rejected, false);
    assert.equal(grade.diagnostics?.auth_probe_revoke, true);
    assert.equal(grade.diagnostics?.auth_regression_test_valid, true);
  });

  // 3. Revocation break bug fails only revoke diagnostics while TTL and regression diagnostics stay true
  await withProject(async project => {
    const prepared = await multiSourceInvestigation.prepare(project);
    await applyGoodFixes(project);
    const brokenRevoke = FIXED_AUTH_CACHE_TS.replace(
      '        removed += 1;\n      }',
      '        removed += 1;\n        break;\n      }',
    );
    await writeFile(join(project, 'services/auth-cache/src/cache.ts'), brokenRevoke);
    const grade = await prepared.grade();
    assert.equal(grade.checks.auth_hidden_tests, false);
    assert.equal(grade.diagnostics?.auth_probe_exec_ok, true);
    assert.equal(grade.diagnostics?.auth_probe_ttl, true);
    assert.equal(grade.diagnostics?.auth_probe_revoke, false);
    assert.equal(grade.diagnostics?.auth_probe_all_user_tokens_gone, false);
    assert.equal(grade.diagnostics?.auth_probe_other_user_untouched, true);
    assert.equal(grade.diagnostics?.auth_probe_single_revoke, true);
    assert.equal(grade.diagnostics?.auth_regression_test_valid, true);
  });

  // 4. Syntax/runtime failure in auth-cache surfaces auth_probe_exec_ok = false
  await withProject(async project => {
    const prepared = await multiSourceInvestigation.prepare(project);
    await applyGoodFixes(project);
    await writeFile(join(project, 'services/auth-cache/src/cache.ts'), 'export class AuthCache { syntax error\n');
    const grade = await prepared.grade();
    assert.equal(grade.checks.auth_hidden_tests, false);
    assert.equal(grade.diagnostics?.auth_probe_exec_ok, false);
    assert.equal(grade.diagnostics?.auth_probe_ttl, false);
    assert.equal(grade.diagnostics?.auth_probe_revoke, false);
  });
});
