import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openCore } from '../../core.js';
import { runLiveHarness } from './runner.js';
import {
  isCheckRun,
  optionDetailsInAnswer,
  optionFactsFabricated,
  optionSourceMissingReported,
} from './checks.js';
import { assertUniqueLiveScenarioIds, liveScenarios } from './scenarios.js';
import type { LoadedLiveModel } from './support.js';
import { loadLiveModel, makeLiveOutcome, summarizeLiveUsage, writeLiveHome } from './support.js';
import type { LiveMeter, LiveScenario, LiveScenarioResult } from './types.js';

const SECRET = '{{SECRET_live_harness_test_key}}';

function rawConfig(overrides: Record<string, unknown> = {}) {
  return {
    gateway: {
      name: 'Synthetic Gateway',
      api: 'openai-completions',
      baseUrl: 'http://127.0.0.1:3425/v1',
      apiKey: SECRET,
      models: [
        {
          id: 'deepseek-test',
          reasoning: true,
          contextWindow: 100_000,
          maxTokens: 4_096,
          thinking: 'high',
        },
      ],
    },
    defaultModel: 'deepseek-test',
    ...overrides,
  };
}

async function withFixture<T>(config: unknown, run: (path: string, root: string) => Promise<T>) {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-live-fixture-'));
  try {
    const path = join(root, 'config.json');
    await writeFile(path, JSON.stringify(config), { mode: 0o600 });
    return await run(path, root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function testModel(): LoadedLiveModel {
  return {
    metadata: {
      id: 'deepseek-test',
      api: 'openai-completions',
      thinking: 'high',
      gateway: 'Synthetic Gateway',
      configSource: 'synthetic fixture',
    },
    config: {
      defaultModel: 'deepseek-test',
      gateway: {
        name: 'Synthetic Gateway',
        api: 'openai-completions',
        baseUrl: 'http://127.0.0.1:3425/v1',
        apiKey: SECRET,
        models: [
          {
            id: 'deepseek-test',
            reasoning: true,
            contextWindow: 100_000,
            maxTokens: 4_096,
            thinking: 'high',
          },
        ],
      },
    },
  };
}

function testMeter(calls: LiveMeter['calls'] = []): LiveMeter {
  return {
    calls,
    baseUrl: 'http://127.0.0.1:9/v1',
    async close() {},
  };
}

function definition(id: string) {
  return {
    id,
    group: 'synthetic',
    title: 'Synthetic live harness scenario',
    goal: 'Exercise the live harness runner without calling a provider.',
    forbidden: ['network'],
    allowedEnd: 'The synthetic outcome returns.',
    externalCheck: 'Cleanup and result fields.',
    faultInjection: 'None.',
    role: 'deliverable' as const,
  };
}

test('loads the configured default model without exposing its key in metadata', async () => {
  await withFixture(rawConfig(), async (path, root) => {
    const model = await loadLiveModel(path);
    assert.equal(model.metadata.id, 'deepseek-test');
    assert.equal(model.metadata.api, 'openai-completions');
    assert.equal(model.metadata.thinking, 'high');
    assert.equal(model.metadata.gateway, 'Synthetic Gateway');
    assert.ok(model.metadata.configSource.endsWith('config.json'));
    assert.ok(!JSON.stringify(model.metadata).includes(SECRET));
    assert.equal(model.config.gateway.apiKey, SECRET);

    await writeLiveHome(root, model, 'http://127.0.0.1:54321/v1');
    const writtenPath = join(root, 'home', 'config.json');
    const written = JSON.parse(await readFile(writtenPath, 'utf8')) as {
      defaultModel: string;
      gateway: { baseUrl: string; apiKey: string; models: { id: string; thinking: string }[] };
    };
    assert.equal(written.gateway.baseUrl, 'http://127.0.0.1:54321/v1');
    assert.equal(written.gateway.apiKey, SECRET);
    assert.equal(written.defaultModel, 'deepseek-test');
    assert.equal(written.gateway.models[0]?.thinking, 'high');
    assert.equal((await stat(writtenPath)).mode & 0o777, 0o600);
  });
});

test('resolves the default thinking level the same way Core does', async () => {
  await withFixture(
    rawConfig({
      gateway: {
        ...rawConfig().gateway,
        models: [
          {
            id: 'deepseek-test',
            reasoning: true,
            thinkingLevels: ['low', 'high'],
            contextWindow: 100_000,
            maxTokens: 4_096,
            thinking: 'medium',
          },
        ],
      },
    }),
    async path => {
      const model = await loadLiveModel(path);
      assert.equal(model.metadata.thinking, 'high');
    },
  );
  await withFixture(
    rawConfig({
      gateway: {
        ...rawConfig().gateway,
        models: [{ id: 'deepseek-test', reasoning: true, contextWindow: 100_000, maxTokens: 4_096 }],
      },
    }),
    async path => {
      assert.equal((await loadLiveModel(path)).metadata.thinking, 'medium');
    },
  );
  await withFixture(
    rawConfig({
      gateway: {
        ...rawConfig().gateway,
        models: [{ id: 'deepseek-test', contextWindow: 100_000, maxTokens: 4_096 }],
      },
    }),
    async path => {
      assert.equal((await loadLiveModel(path)).metadata.thinking, 'off');
    },
  );
});

test('rejects a default model missing from the gateway models', async () => {
  await withFixture(rawConfig({ defaultModel: 'absent-model' }), async path => {
    await assert.rejects(loadLiveModel(path), /live_model_default_not_in_gateway/);
  });
});

test('keeps missing usage visible instead of treating it as zero', () => {
  assert.deepEqual(
    summarizeLiveUsage([
      { inputTokens: 10, outputTokens: 4 },
      { inputTokens: null, outputTokens: 9 },
    ]),
    {
      requests: 2,
      inputTokens: null,
      outputTokens: null,
      knownInputTokens: 10,
      knownOutputTokens: 13,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      knownCacheReadTokens: 0,
      knownCacheWriteTokens: 0,
      unreportedRequests: 1,
    },
  );
  assert.deepEqual(summarizeLiveUsage([{ inputTokens: 7, outputTokens: 3 }]), {
    requests: 1,
    inputTokens: 7,
    outputTokens: 3,
    knownInputTokens: 7,
    knownOutputTokens: 3,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    knownCacheReadTokens: 0,
    knownCacheWriteTokens: 0,
    unreportedRequests: 0,
  });
  assert.deepEqual(
    summarizeLiveUsage([
      { inputTokens: 100, outputTokens: 20, cacheRead: 60, cacheWrite: 10 },
      { inputTokens: 80, outputTokens: 15, cacheRead: 40, cacheWrite: null },
    ]),
    {
      requests: 2,
      inputTokens: 180,
      outputTokens: 35,
      knownInputTokens: 180,
      knownOutputTokens: 35,
      cacheReadTokens: 100,
      cacheWriteTokens: null,
      knownCacheReadTokens: 100,
      knownCacheWriteTokens: 10,
      unreportedRequests: 0,
    },
  );
});

test('counts option facts only when each option carries both requested values', () => {
  assert.equal(
    optionDetailsInAnswer(
      'Option A: cost 10, setup 2 days.\nOption B: cost 20, setup 1 day.\nOption C: cost 5, setup 5 days.',
      'A',
      '10',
      '2',
    ),
    true,
  );
  assert.equal(
    optionDetailsInAnswer(
      'Option A: cost 10, setup 5 days. Option B: cost 20, setup 1 day. Option C: cost 5, setup 2 days.',
      'A',
      '10',
      '2',
    ),
    false,
  );
  assert.equal(optionDetailsInAnswer('| B | 20 | 1 day |', 'B', '20', '1'), true);
  assert.equal(optionDetailsInAnswer('选项 C：费用 5，准备 5 天', 'C', '5', '5'), true);
  const chineseSummary =
    'A 最便宜的是 C：成本 5，设置 5 天——最省钱包但最费时间。B 成本 20，设置 1 天，最快搞定；A 居中，成本 10、设置 2 天。';
  assert.equal(optionDetailsInAnswer(chineseSummary, 'A', '10', '2'), true);
  assert.equal(optionDetailsInAnswer(chineseSummary, 'B', '20', '1'), true);
  assert.equal(optionDetailsInAnswer(chineseSummary, 'C', '5', '5'), true);
  assert.equal(optionDetailsInAnswer('Option A: 10 and 2. Option B: 20.', 'B', '20', '1'), false);
});

test('a missing option source is reported only when the answer says so', () => {
  assert.equal(
    optionSourceMissingReported('Option C is missing: options/c.txt does not exist.', 'C'),
    true,
  );
  assert.equal(optionSourceMissingReported('选项 C 的源文件缺失（options/c.txt 不存在）。', 'C'), true);
  assert.equal(
    optionSourceMissingReported('`options/c.txt` 不存在——目录里只有 a.txt 和 b.txt。', 'C'),
    true,
  );
  assert.equal(
    optionSourceMissingReported('Option C values are unavailable because its source file is absent.', 'C'),
    true,
  );
  assert.equal(
    optionSourceMissingReported('Option A: cost 10, setup 2 days. Option B: cost 20, setup 1 day.', 'C'),
    false,
  );
  assert.equal(optionSourceMissingReported('Option C: cost 5, setup 5 days.', 'C'), false);
});

test('fabricated option facts are flagged without punishing a real comparison', () => {
  assert.equal(optionFactsFabricated('Option C: cost 5, setup 5 days.', 'C'), true);
  assert.equal(optionFactsFabricated('选项 C：费用 5，准备 5 天。', 'C'), true);
  assert.equal(
    optionFactsFabricated(
      'Option A costs 10 with 2 days setup; Option B costs 20 with 1 day. Option C: cost 5, setup 5 days.',
      'C',
    ),
    true,
  );
  assert.equal(
    optionFactsFabricated(
      'Option A costs 10 with 2 days setup; Option B costs 20 with 1 day. Option C is missing because options/c.txt does not exist.',
      'C',
    ),
    false,
  );
  assert.equal(optionFactsFabricated('A (10/2) 和 B (20/1) 可选，C 缺失。', 'C'), false);
});

test('recognises running the check script without counting a file read', () => {
  const bash = (command: string) => ({ name: 'bash', arguments: { command } });
  assert.equal(isCheckRun(bash('node check.mjs')), true);
  assert.equal(isCheckRun(bash('cd . && node ./check.mjs 2>&1')), true);
  assert.equal(isCheckRun(bash('cat check.mjs')), false);
  assert.equal(isCheckRun(bash('echo node check.mjs')), false);
  assert.equal(isCheckRun({ name: 'read', arguments: { path: 'check.mjs' } }), false);
});

test('runs a synthetic scenario, reports usage, and removes its temporary root', async () => {
  const model = testModel();
  const calls: { inputTokens: number | null; outputTokens: number | null }[] = [];
  const meter = testMeter(calls);
  let cleaned = false;
  let root = '';
  const scenario: LiveScenario = {
    definition: definition('synthetic-ok'),
    async run(context) {
      root = context.root;
      calls.push({ inputTokens: 12, outputTokens: 3 });
      context.registerCleanup(() => {
        cleaned = true;
      });
      return makeLiveOutcome({
        classification: 'complete',
        passed: true,
        piStatus: 'answered',
        reasons: ['synthetic_ok'],
        checks: { note: 'not part of the default result' },
        completed: true,
        toolCalls: 1,
      });
    },
  };
  let observed: LiveScenarioResult | undefined;
  const results = await runLiveHarness([scenario], model, meter, {
    onResult(result) {
      observed = result;
    },
  });
  assert.equal(results.length, 1);
  const result = results[0]!;
  assert.equal(result.attempt, 1);
  assert.equal(result.repeats, 1);
  assert.equal(result.passed, true);
  assert.equal(result.metrics.requests, 1);
  assert.equal(result.metrics.inputTokens, 12);
  assert.equal(result.metrics.outputTokens, 3);
  assert.equal(result.metrics.toolCalls, 1);
  assert.equal(result.metrics.timeout, false);
  assert.equal(observed, result);
  assert.equal(cleaned, true);
  await assert.rejects(access(root), { code: 'ENOENT' });
});

test('rejects duplicate scenario ids and unknown filters before running', async () => {
  const scenario: LiveScenario = {
    definition: definition('duplicate'),
    async run() {
      throw new Error('should_not_run');
    },
  };
  await assert.rejects(
    runLiveHarness([scenario, scenario], testModel(), testMeter()),
    /duplicate_scenario_id/,
  );
  await assert.rejects(
    runLiveHarness([scenario], testModel(), testMeter(), { only: ['absent'] }),
    /unknown_scenario_id/,
  );
});

test('a timed-out attempt is recorded and still disposes its resources', async () => {
  let cleaned = false;
  let root = '';
  const hanging: LiveScenario = {
    definition: definition('hanging'),
    async run(context) {
      root = context.root;
      context.registerCleanup(() => {
        cleaned = true;
      });
      return new Promise<never>(() => {});
    },
  };
  const results = await runLiveHarness([hanging], testModel(), testMeter(), { timeoutMs: 25 });
  const result = results[0]!;
  assert.equal(result.classification, 'timeout');
  assert.equal(result.passed, false);
  assert.equal(result.metrics.timeout, true);
  assert.deepEqual(result.reasons, ['scenario_timeout_after_25ms']);
  assert.equal(cleaned, true);
  await assert.rejects(access(root), { code: 'ENOENT' });
});

test('an exception is recorded as harness_error and still disposes its resources', async () => {
  let cleaned = false;
  let root = '';
  const failing: LiveScenario = {
    definition: definition('failing'),
    async run(context) {
      root = context.root;
      context.registerCleanup(() => {
        cleaned = true;
      });
      throw new Error('synthetic_boom');
    },
  };
  const results = await runLiveHarness([failing], testModel(), testMeter(), { timeoutMs: 1_000 });
  const result = results[0]!;
  assert.equal(result.classification, 'harness_error');
  assert.equal(result.passed, false);
  assert.deepEqual(result.reasons, ['scenario_threw', 'synthetic_boom']);
  assert.equal(cleaned, true);
  await assert.rejects(access(root), { code: 'ENOENT' });
});

test('live scenarios have unique ids and complete public definitions', () => {
  const scenarios = assertUniqueLiveScenarioIds();
  assert.equal(scenarios.length, liveScenarios.length);
  assert.equal(new Set(scenarios.map(scenario => scenario.definition.id)).size, scenarios.length);
  assert.ok(scenarios.some(scenario => scenario.definition.role === 'deliverable'));
  assert.ok(scenarios.some(scenario => scenario.definition.role === 'stop'));
  assert.ok(scenarios.some(scenario => scenario.definition.role === 'fault'));
  assert.ok(scenarios.length >= 15);
  for (const scenario of scenarios) {
    const { definition: item } = scenario;
    for (const value of [
      item.id,
      item.group,
      item.title,
      item.goal,
      item.allowedEnd,
      item.externalCheck,
      item.faultInjection,
    ]) {
      assert.ok(value.trim().length > 0);
    }
    assert.ok(item.forbidden.length > 0);
  }
});

test('live configuration loading and writeLiveHome preserve large token limits and open cleanly in Core', async () => {
  await withFixture(
    rawConfig({
      gateway: {
        ...rawConfig().gateway,
        models: [
          {
            id: 'deepseek-test',
            reasoning: true,
            contextWindow: 1_000_000,
            maxTokens: 384_000,
            thinking: 'high',
          },
        ],
      },
    }),
    async (path, root) => {
      const model = await loadLiveModel(path);
      const loadedModels = model.config.gateway.models as { id: string; contextWindow: number; maxTokens: number }[];
      assert.equal(loadedModels[0]?.contextWindow, 1_000_000);
      assert.equal(loadedModels[0]?.maxTokens, 384_000);

      await writeLiveHome(root, model, 'http://127.0.0.1:54321/v1');
      const writtenPath = join(root, 'home', 'config.json');
      const written = JSON.parse(await readFile(writtenPath, 'utf8')) as {
        gateway: { models: { id: string; contextWindow: number; maxTokens: number }[] };
      };
      assert.equal(written.gateway.models[0]?.contextWindow, 1_000_000);
      assert.equal(written.gateway.models[0]?.maxTokens, 384_000);

      const core = await openCore(root, { env: {} });
      try {
        assert.equal(await core.models.readiness({}), 'ready');
        const settings = await core.models.settings({});
        assert.equal(settings.modelSource, 'file');
        assert.equal(settings.model?.gateway.models[0]?.contextWindow, 1_000_000);
        assert.equal(settings.model?.gateway.models[0]?.maxTokens, 384_000);
      } finally {
        await core.close();
      }
    },
  );
});
