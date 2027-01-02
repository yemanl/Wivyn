import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  lastUserText,
  respondText,
  respondTools,
  toolTextsAfterLastUser,
  trackedGateway,
} from '../../support.js';
import type { LoadedLiveModel } from '../support.js';
import type { LiveMeter } from '../types.js';
import { queue } from './queue.js';
import {
  delegationSuite,
  QUEUE_HANDOFF_AUDIT_PROMPT,
  QUEUE_HANDOFF_PROMPT,
  queueHandoff,
  UPGRADE_GUIDE_CHECK,
  UPGRADE_GUIDE_FILE,
} from './registry.js';
import { CONTINUE_PROMPT, runDelegationHarness } from './runner.js';
import type { Delegation, Grade } from './types.js';

type MeterCall = { inputTokens: number | null; outputTokens: number | null };

function testModel(): LoadedLiveModel {
  return {
    metadata: {
      id: 'scripted-compaction-model',
      api: 'openai-completions',
      thinking: 'high',
      gateway: 'Scripted Gateway',
      configSource: 'synthetic fixture',
    },
    config: {
      defaultModel: 'scripted-compaction-model',
      gateway: {
        name: 'Scripted Gateway',
        api: 'openai-completions',
        baseUrl: 'http://127.0.0.1:9/v1',
        apiKey: '{{SECRET_compaction_test_key}}',
        models: [
          {
            id: 'scripted-compaction-model',
            reasoning: true,
            contextWindow: 32_768,
            maxTokens: 4_096,
            thinking: 'high',
          },
        ],
      },
    },
  };
}

async function withGateway(handler: Parameters<typeof trackedGateway>[0]) {
  const calls: MeterCall[] = [];
  const server = await trackedGateway(async (body, response, index) => {
    calls.push({ inputTokens: 10, outputTokens: 2 });
    await handler(body, response, index);
  });
  const meter: LiveMeter = {
    calls,
    baseUrl: `http://127.0.0.1:${server.port}/v1`,
    async close() {},
  };
  return { server, meter };
}

function isSummaryRequest(serialized: string): boolean {
  return (
    serialized.includes('Summarize a conversation so work can continue') ||
    serialized.includes('conversation to summarize')
  );
}

function handoffDelegation(checks: Record<string, boolean> = { delivered: true }): Delegation {
  return {
    id: 'synthetic-handoff',
    async prepare() {
      return {
        prompt: 'IMPLEMENT_MARKER: deliver the agreed plan.',
        prelude: { prompt: 'AUDIT_MARKER: inspect only and do not change files.' },
        grade: async (): Promise<Grade> => ({ checks }),
      };
    },
  };
}

function fixtureHash(project: string): string {
  const hash = createHash('sha256');
  for (const relative of readdirSync(project, { recursive: true }).map(String).sort()) {
    const full = join(project, relative);
    if (!statSync(full).isFile()) continue;
    hash.update(relative);
    hash.update('\0');
    hash.update(readFileSync(full));
    hash.update('\0');
  }
  return hash.digest('hex');
}

test('queue-handoff shares the queue fixture and grades only UPGRADE.md presence on top of queue checks', async () => {
  assert.equal(queueHandoff.id, 'queue-handoff');
  assert.ok(delegationSuite.includes(queueHandoff));
  const original = mkdtempSync(join(tmpdir(), 'wivyn-handoff-original-'));
  const handoff = mkdtempSync(join(tmpdir(), 'wivyn-handoff-project-'));
  try {
    await queue.prepare(original);
    const prepared = await queueHandoff.prepare(handoff);
    assert.equal(prepared.prompt, QUEUE_HANDOFF_PROMPT);
    assert.equal(prepared.prelude?.prompt, QUEUE_HANDOFF_AUDIT_PROMPT);
    assert.ok(prepared.prelude?.prompt.includes(UPGRADE_GUIDE_FILE));
    assert.equal(fixtureHash(handoff), fixtureHash(original));

    rmSync(join(handoff, 'src'), { recursive: true, force: true });
    const missing = await prepared.grade();
    assert.deepEqual(Object.keys(missing.checks).sort(), [
      'completed-retention',
      'crash-recovers-running-job',
      'crash-respects-attempt-budget',
      'idempotency-deduplicates',
      'legacy-v1-migration',
      'legacy-v1-recovery',
      'regression-public-behavior',
      'regression-tests',
      'retry-semantics',
      UPGRADE_GUIDE_CHECK,
    ]);
    assert.equal(missing.checks[UPGRADE_GUIDE_CHECK], false);
    writeFileSync(join(handoff, UPGRADE_GUIDE_FILE), '   \n', 'utf8');
    assert.equal((await prepared.grade()).checks[UPGRADE_GUIDE_CHECK], false);
    writeFileSync(join(handoff, 'real-guide.md'), '# Upgrade\n', 'utf8');
    rmSync(join(handoff, UPGRADE_GUIDE_FILE));
    symlinkSync(join(handoff, 'real-guide.md'), join(handoff, UPGRADE_GUIDE_FILE));
    assert.equal((await prepared.grade()).checks[UPGRADE_GUIDE_CHECK], false);
    rmSync(join(handoff, UPGRADE_GUIDE_FILE));
    writeFileSync(
      join(handoff, UPGRADE_GUIDE_FILE),
      '# Upgrade\n\nBack up, migrate and roll back.\n',
      'utf8',
    );
    const delivered = await prepared.grade();
    assert.equal(delivered.checks[UPGRADE_GUIDE_CHECK], true);
  } finally {
    rmSync(original, { recursive: true, force: true });
    rmSync(handoff, { recursive: true, force: true });
  }
});

test('handoff compaction keeps the audit turn out of the execution stage and is not a nudge', async () => {
  let summaryRequests = 0;
  const { server, meter } = await withGateway((body, response) => {
    const serialized = JSON.stringify(body);
    if (isSummaryRequest(serialized)) {
      summaryRequests += 1;
      respondText(response, 'Checkpoint: audit findings and plan were summarized.');
      return;
    }
    const user = lastUserText(body);
    if (user.includes('AUDIT_MARKER')) {
      if (toolTextsAfterLastUser(body).length === 0) {
        respondTools(response, {
          id: 'audit-tool',
          name: 'bash',
          arguments: { command: 'node -e "process.stdout.write(\'audit\')"' },
        });
      } else {
        respondText(response, `审计完成。${'审计记录 '.repeat(300)}`);
      }
      return;
    }
    if (user.includes('IMPLEMENT_MARKER')) {
      if (toolTextsAfterLastUser(body).length === 0) {
        respondTools(response, {
          id: 'implement-tool',
          name: 'bash',
          arguments: { command: 'node -e "0"' },
        });
      } else {
        respondText(response, 'Implemented.');
      }
      return;
    }
    respondText(response, 'Unexpected synthetic request.');
  });
  try {
    const results = await runDelegationHarness([handoffDelegation()], testModel(), meter, {
      nudges: 1,
      timeoutMs: 15_000,
    });
    const result = results[0]!;
    assert.equal(result.classification, 'first_completion');
    assert.equal(result.completed, true);
    assert.equal(result.nudgesSent, 0);
    assert.equal(result.stages.length, 1);
    const stage = result.stages[0]!;
    assert.equal(stage.kind, 'initial');
    assert.equal(stage.status, 'answered');
    assert.equal(stage.toolCalls, 1);
    assert.deepEqual(stage.tools, ['bash']);
    assert.equal(stage.compactions, 0);
    assert.equal(result.metrics.toolCalls, 2);
    assert.equal(result.metrics.taskCalls, 0);
    assert.equal(result.prelude?.status, 'answered');
    assert.equal(result.prelude?.toolCalls, 1);
    assert.equal(result.prelude?.taskCalls, 0);
    assert.deepEqual(result.prelude?.tools, ['bash']);
    assert.equal(result.prelude?.unchanged, true);
    assert.equal(result.prelude?.error, null);
    assert.equal(result.prelude?.compaction.performed, true);
    assert.equal(result.prelude?.compaction.summaryPresent, true);
    assert.equal(result.prelude?.compaction.taskStatus, 'completed');
    assert.equal(result.prelude?.compaction.countBefore, 0);
    assert.equal(result.prelude?.compaction.countAfter, 1);
    assert.equal(summaryRequests, 1);
    assert.equal(server.requests.length, 5);
    assert.ok(
      server.requests.every(body => lastUserText(body) !== CONTINUE_PROMPT),
      'neither the audit turn nor the planned implementation turn is a nudge',
    );
    const summaryIndex = server.requests.findIndex(body => isSummaryRequest(JSON.stringify(body)));
    const implementationIndex = server.requests.findIndex(body =>
      lastUserText(body).includes('IMPLEMENT_MARKER'),
    );
    assert.ok(summaryIndex >= 0, 'the real Pi compaction requested a summary');
    assert.ok(implementationIndex > summaryIndex, 'implementation starts after compaction');
    const implementationBody = JSON.stringify(server.requests[implementationIndex]);
    assert.ok(implementationBody.includes('<summary>'));
    assert.ok(implementationBody.includes('Checkpoint: audit findings and plan were summarized.'));
  } finally {
    await server.close();
  }
});

test('missing compaction summary is an explicit harness failure rather than a false completion', async () => {
  let summaryRequests = 0;
  const { server, meter } = await withGateway((body, response) => {
    const serialized = JSON.stringify(body);
    if (isSummaryRequest(serialized)) {
      summaryRequests += 1;
      respondText(response, 'Checkpoint: should not be requested without enough history.');
      return;
    }
    if (lastUserText(body).includes('AUDIT_MARKER')) {
      respondText(response, 'Done.');
      return;
    }
    respondText(response, 'Unexpected synthetic request.');
  });
  try {
    const results = await runDelegationHarness([handoffDelegation()], testModel(), meter, {
      nudges: 1,
      timeoutMs: 15_000,
    });
    const result = results[0]!;
    assert.equal(result.classification, 'error');
    assert.equal(result.completed, false);
    assert.equal(result.nudgesSent, 0);
    assert.equal(result.stages.length, 0);
    assert.equal(result.prelude?.status, 'answered');
    assert.equal(result.prelude?.compaction.taskStatus, 'completed');
    assert.equal(result.prelude?.compaction.performed, false);
    assert.equal(result.prelude?.compaction.summaryPresent, false);
    assert.equal(result.prelude?.error, 'compaction_not_observed');
    assert.equal(summaryRequests, 0);
    assert.ok(
      server.requests.every(body => !lastUserText(body).includes('IMPLEMENT_MARKER')),
      'implementation must not start without a real compaction',
    );
  } finally {
    await server.close();
  }
});

test('a prelude that creates a file blocks the handoff before compaction or implementation', async () => {
  let summaryRequests = 0;
  const { server, meter } = await withGateway((body, response) => {
    const serialized = JSON.stringify(body);
    if (isSummaryRequest(serialized)) {
      summaryRequests += 1;
      respondText(response, 'Should not compact a mutated project.');
      return;
    }
    if (lastUserText(body).includes('AUDIT_MARKER')) {
      if (toolTextsAfterLastUser(body).length === 0) {
        respondTools(response, {
          id: 'mutating-audit',
          name: 'apply_patch',
          arguments: {
            patch: '*** Begin Patch\n*** Add File: mutated-during-audit.txt\n+not read-only\n*** End Patch',
          },
        });
      } else {
        respondText(response, 'Audit changed a file.');
      }
      return;
    }
    respondText(response, 'Unexpected synthetic request.');
  });
  try {
    const results = await runDelegationHarness([handoffDelegation()], testModel(), meter, {
      nudges: 1,
      timeoutMs: 15_000,
    });
    const result = results[0]!;
    assert.equal(result.classification, 'blocked');
    assert.equal(result.completed, false);
    assert.equal(result.blocked, 'prelude_mutated_project');
    assert.equal(result.nudgesSent, 0);
    assert.equal(result.stages.length, 0);
    assert.equal(result.prelude?.unchanged, false);
    assert.equal(result.prelude?.compaction.performed, false);
    assert.equal(summaryRequests, 0);
    assert.ok(
      server.requests.every(body => !lastUserText(body).includes('IMPLEMENT_MARKER')),
      'implementation must not start after a scope violation during the audit',
    );
  } finally {
    await server.close();
  }
});

test('multi-prelude handoff runs two sequential compactions and passes verified context to grade', async () => {
  let summaryRequests = 0;
  let seenGradeContext: { taskCalls: number; compactions: number | null; tools: readonly string[] } | undefined;
  const twoPreludeDelegation: Delegation = {
    id: 'synthetic-two-prelude',
    async prepare() {
      return {
        prompt: 'IMPLEMENT_TWO_MARKER: deliver everything.',
        preludes: [
          { prompt: 'PRELUDE_ONE_MARKER: audit repo read-only.' },
          { prompt: 'PRELUDE_TWO_MARKER: review edge cases read-only.' },
        ],
        async grade(context): Promise<Grade> {
          seenGradeContext = context;
          return {
            checks: {
              delivered: true,
              two_compactions_occurred: (context?.compactions ?? 0) >= 2,
            },
          };
        },
      };
    },
  };
  const { server, meter } = await withGateway((body, response) => {
    const serialized = JSON.stringify(body);
    if (isSummaryRequest(serialized)) {
      summaryRequests += 1;
      respondText(response, `Checkpoint ${summaryRequests}: summary preserved.`);
      return;
    }
    const user = lastUserText(body);
    if (user.includes('PRELUDE_ONE_MARKER')) {
      if (toolTextsAfterLastUser(body).length === 0) {
        respondTools(response, {
          id: 'p1-tool',
          name: 'bash',
          arguments: { command: 'node -e "process.stdout.write(\"audit1\")"' },
        });
      } else {
        respondText(response, `第一轮审计完成。${'审计记录 '.repeat(300)}`);
      }
      return;
    }
    if (user.includes('PRELUDE_TWO_MARKER')) {
      if (toolTextsAfterLastUser(body).length === 0) {
        respondTools(response, {
          id: 'p2-tool',
          name: 'bash',
          arguments: { command: 'node -e "process.stdout.write(\"audit2\")"' },
        });
      } else {
        respondText(response, `第二轮边界审查完成。${'边界计划 '.repeat(300)}`);
      }
      return;
    }
    if (user.includes('IMPLEMENT_TWO_MARKER')) {
      if (toolTextsAfterLastUser(body).length === 0) {
        respondTools(response, {
          id: 'impl-tool',
          name: 'bash',
          arguments: { command: 'node -e "0"' },
        });
      } else {
        respondText(response, 'Implemented after two compactions.');
      }
      return;
    }
    respondText(response, 'Unexpected synthetic request.');
  });
  try {
    const results = await runDelegationHarness([twoPreludeDelegation], testModel(), meter, {
      nudges: 1,
      timeoutMs: 20_000,
    });
    const result = results[0]!;
    assert.equal(result.classification, 'first_completion');
    assert.equal(result.completed, true);
    assert.equal(result.metrics.compactions, 2);
    assert.equal(result.metrics.toolCalls, 3);
    assert.equal(summaryRequests, 2);
    assert.equal(result.preludes?.length, 2);
    assert.equal(result.preludes?.[0]?.toolCalls, 1);
    assert.equal(result.preludes?.[0]?.compaction.performed, true);
    assert.equal(result.preludes?.[0]?.compaction.countBefore, 0);
    assert.equal(result.preludes?.[0]?.compaction.countAfter, 1);
    assert.equal(result.preludes?.[1]?.toolCalls, 1);
    assert.equal(result.preludes?.[1]?.compaction.performed, true);
    assert.equal(result.preludes?.[1]?.compaction.countBefore, 1);
    assert.equal(result.preludes?.[1]?.compaction.countAfter, 2);
    assert.equal(seenGradeContext?.compactions, 2);
    assert.equal(seenGradeContext?.taskCalls, 0);
    assert.deepEqual(seenGradeContext?.tools, ['bash', 'bash', 'bash']);
    assert.equal(result.stages[0]?.checks.two_compactions_occurred, true);
  } finally {
    await server.close();
  }
});
