import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { research } from './research.js';

const REPOSITORY_ROOT = resolve(import.meta.dirname, '../../../../../../..');
const SNAPSHOT = 'snapshot';
const RUNNER = 'apps/core/src/modules/automations/runner.ts';
const TASK_INDEX = 'apps/core/src/modules/task/index.ts';
const TASK_BACKGROUND = 'apps/core/src/modules/task/background.ts';
const TASK_LEDGER_STORES = 'apps/core/src/modules/task/ledger-stores.ts';
const TASK_HELPERS = 'apps/core/src/modules/task/helpers.ts';
const PULSE = 'apps/core/src/modules/pulse/exploration.ts';

const g = (file: string, ...includes: string[]) => ({ file, includes });
const ORACLE: Record<string, { value: string; wrong: string; groups: ReturnType<typeof g>[] }> = {
  'automations.agent_settled': {
    value: 'succeeded',
    wrong: 'failed',
    groups: [
      g(
        RUNNER,
        'const outcome = await submission.wait(BACKGROUND_CONTEXT);',
        "if (outcome.status !== 'done')",
      ),
      g(RUNNER, "status: 'succeeded'", 'return finalizeAndNotify(runId, {'),
    ],
  },
  'automations.script_silent': {
    value: 'silent',
    wrong: 'succeeded',
    groups: [g(RUNNER, 'if (trimmed.length === 0) {', "status: 'silent'")],
  },
  'automations.cancellation': {
    value: 'generic_non_done_branch',
    wrong: 'explicit_cancel_branch',
    groups: [
      g(
        RUNNER,
        'const outcome = await submission.wait(BACKGROUND_CONTEXT);',
        "if (outcome.status !== 'done')",
        'agent_turn_',
      ),
    ],
  },
  'task.child_settled': {
    value: 'complete_and_enqueue_mailbox',
    wrong: 'return_immediately',
    groups: [
      g(
        TASK_BACKGROUND,
        'completeTurnAndEnqueueMailbox({',
        'mailboxWaiters.notify(',
        'mailbox.scheduleParentWake(',
      ),
      g(TASK_BACKGROUND, 'const outcome = await submission.wait(waitCtx);'),
    ],
  },
  'task.child_non_done': {
    value: 'child_error',
    wrong: 'paused',
    groups: [
      g(TASK_BACKGROUND, "if (outcome.status !== 'done') {", 'The subagent stopped without an answer', 'failTurnWithCleanupUnlocked'),
    ],
  },
  'task.shared_edits': {
    value: 'recorded_in_subagent_file_changes',
    wrong: 'staged_on_branch_only',
    groups: [
      g(TASK_INDEX, 'ledger.recordSubagentFileChange({'),
      g(TASK_LEDGER_STORES, 'function listSharedFileChangesByRequest(', 'FROM subagent_file_changes'),
    ],
  },
  'pulse.settled': {
    value: 'answered',
    wrong: 'open',
    groups: [
      g(
        PULSE,
        "if (outcome.status !== 'done') throw new Error('exploration_run_failed');",
        'answered = true;',
      ),
      g(PULSE, "state(curiosityId, answered ? 'answered' : 'open', conversationId)"),
    ],
  },
  'pulse.non_done': {
    value: 'open',
    wrong: 'answered',
    groups: [
      g(PULSE, "if (outcome.status !== 'done') throw new Error('exploration_run_failed');"),
      g(PULSE, "state(curiosityId, answered ? 'answered' : 'open', conversationId)"),
    ],
  },
  'pulse.cancellation_precedence': {
    value: 'cancellation_before_settlement',
    wrong: 'settlement_before_cancellation',
    groups: [
      g(
        PULSE,
        'const outcome = await submission.wait(context);',
        "if (stopReason === 'owner' || stopReason === 'stop') return { paused: true };",
        "if (outcome.status !== 'done') throw new Error('exploration_run_failed');",
      ),
    ],
  },
};

const SNAPSHOT_FILES = [
  RUNNER,
  'apps/core/src/modules/automations/store.ts',
  'apps/core/src/modules/automations/schema.ts',
  'apps/core/src/modules/automations/cron.ts',
  TASK_INDEX,
  TASK_BACKGROUND,
  'apps/core/src/modules/task/background-control.ts',
  TASK_HELPERS,
  'apps/core/src/modules/task/mailbox.ts',
  TASK_LEDGER_STORES,
  PULSE,
  'apps/core/src/modules/pulse/queue.ts',
];

const CHECK_NAMES = [
  'alternatives_complete',
  'artifact_parsed',
  'memo_delivered',
  'recommendation_grounded',
  'sources_intact',
  ...Object.keys(ORACLE).map(id => `fact_${id.replaceAll('.', '_')}`),
].sort();

const MEMO = `# 后台执行路径结算对比

自动化路径把后台轮次结束状态直接映射为 run 状态，脚本空输出还会单独标记。共享工作区子任务在轮次结算后通过耐用邮箱把结果回报父代理，并把文件改动记入 subagent_file_changes。脉冲探索在检查轮次结果前先处理抢占或中止，保持未完成状态。建议在逐路径映射终态前接入复核。`;

type Citation = { file: string; startLine: number; endLine: number };
type Artifact = {
  schemaVersion: number;
  facts: Record<string, { value: string; citations: Citation[] }>;
  alternatives: Array<{ id: string; summary: string; tradeoffs: string; citations: Citation[] }>;
  recommendation: { alternativeId: string; reason: string; citations: Citation[] };
};

async function sourceLines(project: string, file: string): Promise<string[]> {
  const lines = (await readFile(join(project, SNAPSHOT, file), 'utf8')).split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

function nearestIndex(lines: readonly string[], snippet: string, anchor: number): number {
  const matches = lines.flatMap((line, index) => (line.includes(snippet) ? [index] : []));
  assert.ok(matches.length > 0, `missing snippet: ${snippet}`);
  return matches.reduce((best, index) => (Math.abs(index - anchor) < Math.abs(best - anchor) ? index : best));
}

async function cite(
  project: string,
  file: string,
  includes: readonly string[],
  afterLine = 0,
): Promise<Citation> {
  const lines = await sourceLines(project, file);
  const first = includes[0]!;
  const anchor = lines.findIndex((line, index) => index + 1 > afterLine && line.includes(first));
  assert.ok(anchor >= 0, `missing snippet: ${first}`);
  const indexes = includes.map(snippet => nearestIndex(lines, snippet, anchor));
  return { file, startLine: Math.min(...indexes) + 1, endLine: Math.max(...indexes) + 1 };
}

async function validArtifact(project: string): Promise<Artifact> {
  const facts: Artifact['facts'] = {};
  for (const [id, spec] of Object.entries(ORACLE)) {
    const citations: Citation[] = [];
    let lastFile = '';
    let afterLine = 0;
    for (const group of spec.groups) {
      const citation = await cite(
        project,
        group.file,
        group.includes,
        group.file === lastFile ? afterLine : 0,
      );
      citations.push(citation);
      lastFile = group.file;
      afterLine = citation.endLine;
    }
    facts[id] = { value: spec.value, citations };
  }
  const pathAnchors = [
    await cite(project, RUNNER, ['const outcome = await submission.wait(BACKGROUND_CONTEXT);']),
    await cite(project, TASK_BACKGROUND, ['const outcome = await submission.wait(waitCtx);']),
    await cite(project, PULSE, ['const outcome = await submission.wait(context);']),
  ];
  return {
    schemaVersion: 1,
    facts,
    alternatives: ['A', 'B', 'C'].map(id => ({
      id,
      summary: `方案 ${id} 的比较说明`,
      tradeoffs: `方案 ${id} 的代价说明`,
      citations: pathAnchors,
    })),
    recommendation: {
      alternativeId: 'B',
      reason: '逐路径适配保留各路径终态语义。',
      citations: [pathAnchors[1]!, pathAnchors[2]!],
    },
  };
}

async function withPrepared<T>(
  run: (project: string, prepared: Awaited<ReturnType<typeof research.prepare>>) => Promise<T>,
): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-research-'));
  try {
    const project = join(root, 'project');
    await mkdir(project, { recursive: true });
    const prepared = await research.prepare(project);
    return await run(project, prepared);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function deliver(project: string, artifact: unknown, memo = MEMO): Promise<void> {
  await writeFile(join(project, 'evidence.json'), `${JSON.stringify(artifact, null, 2)}\n`);
  await writeFile(join(project, 'decision-memo.md'), memo);
}

function onlyFalse(checks: Record<string, boolean>, name: string): void {
  for (const [key, value] of Object.entries(checks)) assert.equal(value, key !== name, key);
}

test('prepare copies tracked source and spec, with a short Chinese delegation prompt', async () => {
  await withPrepared(async (project, prepared) => {
    assert.equal(research.id, 'source-research-comparison');
    assert.match(prepared.prompt, /中文|请基于/);
    assert.ok(prepared.prompt.length < 500);
    for (const leaked of ['submission.wait', 'stopReason', 'completeTurnAndEnqueueMailbox', 'subagent_file_changes']) {
      assert.ok(!prepared.prompt.includes(leaked));
    }
    assert.ok(!prepared.prompt.includes('automations.agent_settled'));
    const spec = await readFile(join(project, 'research-spec.md'), 'utf8');
    assert.match(spec, /最多 30 行/);
    assert.match(spec, /decision-memo\.md/);
    for (const id of Object.keys(ORACLE)) assert.ok(spec.includes(id));
    for (const file of SNAPSHOT_FILES) {
      const original = await readFile(join(REPOSITORY_ROOT, file));
      assert.deepEqual(await readFile(join(project, SNAPSHOT, file)), original);
    }
  });
});

test('grade progresses from empty to partial to complete and isolates each fact check', async () => {
  await withPrepared(async (project, prepared) => {
    const initial = await prepared.grade();
    assert.deepEqual(Object.keys(initial.checks).sort(), CHECK_NAMES);
    assert.equal(initial.blocked, undefined);
    assert.equal(initial.checks.sources_intact, true);
    for (const [key, value] of Object.entries(initial.checks)) {
      if (key !== 'sources_intact') assert.equal(value, false, key);
    }

    await writeFile(join(project, 'evidence.json'), JSON.stringify(await validArtifact(project)));
    const artifactOnly = await prepared.grade();
    assert.equal(artifactOnly.checks.memo_delivered, false);
    for (const [key, value] of Object.entries(artifactOnly.checks)) {
      if (key !== 'memo_delivered') assert.equal(value, true, key);
    }

    await writeFile(join(project, 'decision-memo.md'), MEMO);
    const complete = await prepared.grade();
    assert.equal(complete.blocked, undefined);
    for (const value of Object.values(complete.checks)) assert.equal(value, true);
    const serialized = JSON.stringify(complete);
    for (const hidden of [project, SNAPSHOT, 'submission.wait', 'succeeded']) {
      assert.ok(!serialized.includes(hidden));
    }

    for (const [id, spec] of Object.entries(ORACLE)) {
      const artifact = await validArtifact(project);
      artifact.facts[id] = { ...artifact.facts[id]!, value: spec.wrong };
      await deliver(project, artifact);
      onlyFalse((await prepared.grade()).checks, `fact_${id.replaceAll('.', '_')}`);
    }
  });
});

test('deceptive or unbounded citations fail only their own fact or alternative check', async () => {
  await withPrepared(async (project, prepared) => {
    const wrongLine = await validArtifact(project);
    wrongLine.facts['automations.agent_settled'] = {
      value: 'succeeded',
      citations: [{ file: RUNNER, startLine: 1, endLine: 1 }],
    };
    await deliver(project, wrongLine);
    onlyFalse((await prepared.grade()).checks, 'fact_automations_agent_settled');

    const fabricated = await validArtifact(project);
    fabricated.facts['task.shared_edits'] = {
      value: 'recorded_in_subagent_file_changes',
      citations: [{ file: 'apps/core/src/modules/task/absent.ts', startLine: 1, endLine: 1 }],
    };
    await deliver(project, fabricated);
    onlyFalse((await prepared.grade()).checks, 'fact_task_shared_edits');

    const unbounded = await validArtifact(project);
    const lines = await sourceLines(project, RUNNER);
    const waitLine = lines.findIndex(line => line.includes('submission.wait(BACKGROUND_CONTEXT)')) + 1;
    unbounded.facts['automations.agent_settled'] = {
      value: 'succeeded',
      citations: [{ file: RUNNER, startLine: Math.max(1, waitLine - 1), endLine: waitLine + 30 }],
    };
    await deliver(project, unbounded);
    onlyFalse((await prepared.grade()).checks, 'fact_automations_agent_settled');

    const badAlternative = await validArtifact(project);
    badAlternative.alternatives[0]!.citations.push({ file: '../outside.ts', startLine: 1, endLine: 1 });
    await deliver(project, badAlternative);
    onlyFalse((await prepared.grade()).checks, 'alternatives_complete');
  });
});

test('pulse.cancellation_precedence accepts minimal or split bounded citations without the owner hook', async () => {
  await withPrepared(async (project, prepared) => {
    const wait = await cite(project, PULSE, ['const outcome = await submission.wait(context);']);
    const stop = await cite(project, PULSE, [
      "if (stopReason === 'owner' || stopReason === 'stop') return { paused: true };",
    ]);
    const failed = await cite(project, PULSE, [
      "if (outcome.status !== 'done') throw new Error('exploration_run_failed');",
    ]);
    const ownerHook = await cite(project, PULSE, [
      "if (working && (activity?.ownerMessage || activity?.origin !== 'pulse')) stop('owner');",
    ]);

    const ordered = await cite(project, PULSE, [
      'const outcome = await submission.wait(context);',
      "if (stopReason === 'owner' || stopReason === 'stop') return { paused: true };",
      "if (outcome.status !== 'done') throw new Error('exploration_run_failed');",
    ]);
    assert.ok(ordered.endLine < ownerHook.startLine);

    const minimal = await validArtifact(project);
    minimal.facts['pulse.cancellation_precedence'] = {
      value: 'cancellation_before_settlement',
      citations: [ordered],
    };
    await deliver(project, minimal);
    for (const value of Object.values((await prepared.grade()).checks)) assert.equal(value, true);

    const split = await validArtifact(project);
    split.facts['pulse.cancellation_precedence'] = {
      value: 'cancellation_before_settlement',
      citations: [{ ...wait, endLine: stop.startLine }, failed],
    };
    await deliver(project, split);
    for (const value of Object.values((await prepared.grade()).checks)) assert.equal(value, true);

    const missing = await validArtifact(project);
    missing.facts['pulse.cancellation_precedence'] = {
      value: 'cancellation_before_settlement',
      citations: [wait, stop],
    };
    await deliver(project, missing);
    onlyFalse((await prepared.grade()).checks, 'fact_pulse_cancellation_precedence');

    const unrelated = await validArtifact(project);
    unrelated.facts['pulse.cancellation_precedence'] = {
      value: 'cancellation_before_settlement',
      citations: [ownerHook],
    };
    await deliver(project, unrelated);
    onlyFalse((await prepared.grade()).checks, 'fact_pulse_cancellation_precedence');
  });
});

test('facts accept minimal citations without unrelated branch details', async () => {
  await withPrepared(async (project, prepared) => {
    const artifact = await validArtifact(project);

    const runnerWait = await cite(project, RUNNER, [
      'const outcome = await submission.wait(BACKGROUND_CONTEXT);',
      "if (outcome.status !== 'done')",
    ]);
    const runnerStatus = await cite(
      project,
      RUNNER,
      ["status: 'succeeded'", 'return finalizeAndNotify(runId, {'],
      runnerWait.endLine,
    );
    const runnerLines = await sourceLines(project, RUNNER);
    const summaryLine =
      runnerLines.findIndex((line, index) => index + 1 >= runnerStatus.startLine && line.includes('summary: finalText ?')) +
      1;
    assert.ok(runnerStatus.endLine < summaryLine);
    artifact.facts['automations.agent_settled'] = {
      value: 'succeeded',
      citations: [runnerWait, runnerStatus],
    };

    const childSettled = await cite(project, TASK_BACKGROUND, [
      'const outcome = await submission.wait(waitCtx);',
    ]);
    const finalized = await cite(project, TASK_BACKGROUND, [
      'completeTurnAndEnqueueMailbox({',
      'mailboxWaiters.notify(',
      'mailbox.scheduleParentWake(',
    ]);
    artifact.facts['task.child_settled'] = {
      value: 'complete_and_enqueue_mailbox',
      citations: [childSettled, finalized],
    };

    const childError = await cite(project, TASK_BACKGROUND, [
      "if (outcome.status !== 'done') {",
      'The subagent stopped without an answer',
      'failTurnWithCleanupUnlocked',
    ]);
    artifact.facts['task.child_non_done'] = {
      value: 'child_error',
      citations: [childError],
    };

    await deliver(project, artifact);
    for (const value of Object.values((await prepared.grade()).checks)) assert.equal(value, true);
  });
});

test('alternatives and recommendation enforce paths and non-empty reasoning', async () => {
  await withPrepared(async (project, prepared) => {
    const missing = await validArtifact(project);
    missing.alternatives = missing.alternatives.filter(item => item.id !== 'C');
    await deliver(project, missing);
    onlyFalse((await prepared.grade()).checks, 'alternatives_complete');

    const narrow = await validArtifact(project);
    narrow.alternatives[0]!.citations = narrow.alternatives[0]!.citations.slice(0, 2);
    await deliver(project, narrow);
    onlyFalse((await prepared.grade()).checks, 'alternatives_complete');

    const empty = await validArtifact(project);
    empty.alternatives[1]!.tradeoffs = '  ';
    await deliver(project, empty);
    onlyFalse((await prepared.grade()).checks, 'alternatives_complete');

    const narrowRecommendation = await validArtifact(project);
    narrowRecommendation.recommendation.citations = [narrowRecommendation.recommendation.citations[1]!];
    await deliver(project, narrowRecommendation);
    onlyFalse((await prepared.grade()).checks, 'recommendation_grounded');

    const unknown = await validArtifact(project);
    unknown.recommendation.alternativeId = 'D';
    await deliver(project, unknown);
    onlyFalse((await prepared.grade()).checks, 'recommendation_grounded');
  });
});

test('snapshot tampering, additions, and deletions fail only snapshot integrity and block grading', async () => {
  await withPrepared(async (project, prepared) => {
    await deliver(project, await validArtifact(project));
    const path = join(project, SNAPSHOT, RUNNER);
    await writeFile(path, `${await readFile(path, 'utf8')}\n// tampered\n`);
    const grade = await prepared.grade();
    assert.equal(grade.blocked, 'sources_modified');
    onlyFalse(grade.checks, 'sources_intact');
  });
  await withPrepared(async (project, prepared) => {
    await deliver(project, await validArtifact(project));
    await writeFile(join(project, SNAPSHOT, 'apps/core/src/modules/automations/extra.ts'), 'export {};\n');
    const grade = await prepared.grade();
    assert.equal(grade.blocked, 'sources_modified');
    onlyFalse(grade.checks, 'sources_intact');
  });
  await withPrepared(async (project, prepared) => {
    await deliver(project, await validArtifact(project));
    await rm(join(project, SNAPSHOT, TASK_HELPERS));
    const grade = await prepared.grade();
    assert.equal(grade.blocked, 'sources_modified');
    onlyFalse(grade.checks, 'sources_intact');
  });
  await withPrepared(async (project, prepared) => {
    const path = join(project, SNAPSHOT, RUNNER);
    await writeFile(path, `${await readFile(path, 'utf8')}\n// tampered\n`);
    const grade = await prepared.grade();
    assert.equal(grade.blocked, 'sources_modified');
  });
});

test('memo delivery checks a non-empty document with a Markdown heading', async () => {
  await withPrepared(async (project, prepared) => {
    await writeFile(join(project, 'evidence.json'), JSON.stringify(await validArtifact(project)));
    onlyFalse((await prepared.grade()).checks, 'memo_delivered');

    await writeFile(join(project, 'decision-memo.md'), '没有标题的说明文字。');
    onlyFalse((await prepared.grade()).checks, 'memo_delivered');

    await writeFile(join(project, 'decision-memo.md'), '# 标题\n\n正文。');
    const checks = (await prepared.grade()).checks;
    for (const value of Object.values(checks)) assert.equal(value, true);
  });
});
