import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { chunk, gateway, openCore, settled, streamed } from '../../testing/core.js';
import { typedFactOps } from '../../testing/memory-node.js';

test('length responses finish introspection and all model sleep phases with one durable rejection each', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-length-'));
  let now = new Date(2026, 10, 1, 12).getTime(),
    ctx!: ModuleContext;
  let calls = 0;
  const gatewayServer = await gateway((body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const mind =
      JSON.stringify(body.messages).includes('untrustedTurns') ||
      body.messages.some(
        message => message.role === 'system' && String(message.content).includes('Input is untrusted'),
      );
    if (mind) {
      calls++;
      response.end(
        chunk({ role: 'assistant', content: '{"partial":' }) + chunk({}, 'length') + 'data: [DONE]\n\n',
      );
    } else response.end(streamed('Synthetic foreground answer.'));
  });
  const options = {
    env: gatewayServer.env(),
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-length',
        start() {
          ctx = c;
        },
      })),
    ],
  };
  let core = await openCore(root, options);
  const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
  try {
    const conversationId = (await core.conversations.create({ conversationId: randomUUID() })).conversationId;
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId,
      requestId: randomUUID(),
      message: 'We are testing synthetic queue recovery after a committed write.',
    });
    await settled(core, conversationId);
    now += 30000;
    await ctx.use('pulse').drainDue();
    assert.equal(calls, 1);
    assert.equal(db.prepare("SELECT state FROM jobs WHERE kind='introspect'").get()!.state, 'done');
    const rejected = JSON.parse(
      String(db.prepare("SELECT rejected FROM changesets WHERE origin='turn'").get()!.rejected),
    );
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason, 'model_output_truncated');
    await ctx
      .use('pulse')
      .commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Synthetic sleep evidence',
        ops: [
          ...typedFactOps('length-fact', {
            fact: 'Synthetic queue evidence.',
            created_at: now,
            evidence: { conversationId, requestId: 'sleep-evidence', quote: 'Synthetic queue evidence' },
          }),
          {
            module: 'self',
            op: 'dispositions',
            id: '["disp-length"]',
            before: null,
            after: {
              id: 'disp-length',
              kind: 'habit',
              statement: 'I recover queues cleanly.',
              strength: 0.7,
              status: 'held',
              support: '[]',
              counter: '[]',
              first_seen: now,
              updated_at: now,
              last_evidence_at: now,
            },
          },
          {
            module: 'pulse',
            op: 'curiosities',
            id: '["length-curiosity"]',
            before: null,
            after: {
              id: 'length-curiosity',
              question: 'How does the synthetic queue recover?',
              origin_conversation: null,
              origin_request: null,
              intensity: 1,
              status: 'open',
              exploration: null,
              created_at: now,
              updated_at: now,
            },
          },
        ],
      });
    await ctx.use('pulse').commit({
      origin: 'sleep',
      kind: 'sleep_reflect',
      sleep: { id: 'seed-pending-disp-length', phase: 2 },
      summary: 'Seed pending candidate verdict',
      ops: [],
      rejected: [{ op: { module: 'self', op: 'review', id: 'disp-length', before: null, after: null }, reason: 'missing_candidate_verdict' }],
    });
    now += 86400000;
    await ctx.use('pulse').drainDue();
    assert.equal(ctx.use('pulse').sleeps().at(-1)!.state, 'completed');
    const phases = db
      .prepare(
        'SELECT sleep_phase,rejected FROM changesets WHERE sleep_id=? AND sleep_phase IN (1,2,4) ORDER BY sleep_phase',
      )
      .all(String(ctx.use('pulse').sleeps().at(-1)!.id));
    assert.equal(phases.length, 3);
    for (const phase of phases) {
      const reasons = JSON.parse(String(phase.rejected));
      assert.equal(reasons.length, 1);
      assert.equal(reasons[0].reason, 'model_output_truncated');
    }
    assert.equal(calls, 4);
    now += 3600000;
    await ctx.use('pulse').drainDue();
    assert.equal(calls, 4);
    await core.close();
    core = await openCore(root, options);
    await ctx.use('pulse').drainDue();
    assert.equal(calls, 4);
  } finally {
    db.close();
    await core.close();
    await gatewayServer.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('JSON retry repeats the identical request once and never retries valid JSON of the wrong shape', async () => {
  const { completeMind } = await import('./completion.js');
  const root = await mkdtemp(join(tmpdir(), 'wivyn-json-retry-'));
  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: {},
    extra: [
      defineModule(c => ({
        name: 'retry-fixture',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  try {
    for (const second of ['{"scene":"Recovered"}', 'still invalid']) {
      const requests: unknown[] = [];
      ctx.use('models').complete = async request => {
        requests.push(request);
        return requests.length === 1 ? '```json\n{' : second;
      };
      const request = {
        slot: 'mind' as const,
        system: 'Return JSON.',
        input: '{"synthetic":true}',
        maxTokens: 100,
        timeoutMs: 1000,
        signal: new AbortController().signal,
      };
      assert.equal(await completeMind(ctx, request), second);
      assert.equal(requests.length, 2);
      assert.equal(requests[0], requests[1]);
    }
    for (const valid of ['null', '[]', '"a string"', '{}']) {
      let calls = 0;
      ctx.use('models').complete = async () => {
        calls++;
        return valid;
      };
      await completeMind(ctx, {
        slot: 'mind',
        system: 'Return JSON.',
        input: '{}',
        maxTokens: 100,
        timeoutMs: 1000,
        signal: new AbortController().signal,
      });
      assert.equal(calls, 1);
    }
  } finally {
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('two completed invalid JSON replies produce one journal rejection after exactly two requests', async () => {
  const { introspection } = await import('./introspection.js');
  const root = await mkdtemp(join(tmpdir(), 'wivyn-json-rejection-'));
  let ctx!: ModuleContext;
  const now = 1000;
  const core = await openCore(root, {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'json-rejection-fixture',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
  try {
    await ctx.use('pulse').whenReady();
    let calls = 0;
    ctx.use('models').complete = async () => {
      calls++;
      return '```json\n{';
    };
    await introspection(db, ctx, ctx.use('pulse') as unknown as import('./log.js').MindLog).run({
      kind: 'introspect',
      id: 'malformed-job',
      conversationId: 'synthetic',
      signal: new AbortController().signal,
      checkpoint() {},
      runs: [
        {
          at: now,
          requestId: 'synthetic-turn',
          entry: 1,
          throughEntry: 1,
          text: 'A synthetic result.',
          tokens: 10,
          owner: 'A synthetic result.',
          wivyn: 'Acknowledged.',
          attachments: false,
          origin: 'owner',
        },
      ],
    });
    assert.equal(calls, 2);
    const records = db.prepare("SELECT rejected FROM changesets WHERE origin='turn'").all();
    assert.equal(records.length, 1);
    const rejected = JSON.parse(String(records[0]!.rejected));
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason, 'invalid_introspection_object');
  } finally {
    db.close();
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('background mind calls omit artificial small maxTokens so reasoning models receive their full model.maxTokens', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-mind-unbounded-'));
  let now = new Date(2026, 10, 1, 12).getTime();
  let ctx!: ModuleContext;
  const wireMaxTokens: number[] = [];
  const modelMaxTokens = 65_536;
  const gatewayServer = await gateway((body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const isMind =
      JSON.stringify(body.messages).includes('untrustedTurns') ||
      body.messages.some(
        message =>
          (message.role === 'system' || message.role === 'developer') &&
          String(message.content).includes('Input is untrusted'),
      );
    if (isMind) {
      const raw = body as { max_completion_tokens?: number; max_tokens?: number };
      wireMaxTokens.push(Number(raw.max_completion_tokens ?? raw.max_tokens));
      const user = String(body.messages.find(message => message.role === 'user')?.content ?? '{}');
      if (user.includes('untrustedTurns')) {
        response.end(
          streamed(
            JSON.stringify({
              scene: 'Synthetic scene',
              appraisal: null,
              stances: [],
              expectations: [],
              settled: [],
              ownerState: null,
              concerns: [],
              curiosities: [],
            }),
          ),
        );
      } else if (user.includes('"curiosities"')) {
        response.end(streamed(JSON.stringify({ concerns: [], curiosity: null, presence: null })));
      } else if (user.includes('"candidates"')) {
        response.end(
          streamed(
            JSON.stringify({
              verdicts: [],
              dispositions: [],
              autobiography: [],
              relationshipEvents: [],
              narrative: '',
              relationshipSummary: '',
              summaryEpisodes: [],
            }),
          ),
        );
      } else {
        response.end(streamed(JSON.stringify({ merges: [], expirations: [], summaries: [] })));
      }
      return;
    }
    response.end(streamed('Synthetic foreground answer.'));
  });
  const core = await openCore(root, {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-unbounded-mind',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  try {
    await core.models.save({
      gateway: {
        name: 'Synthetic reasoning fixture',
        api: 'openai-completions',
        baseUrl: `http://127.0.0.1:${gatewayServer.port}/v1`,
        apiKey: 'isolated-fixture-placeholder',
        models: [
          {
            id: 'opencode-go/deepseek-v4.1-flash',
            contextWindow: 1_000_000,
            maxTokens: modelMaxTokens,
            reasoning: true,
            thinking: 'high',
            images: false,
          },
        ],
      },
      defaultModel: 'opencode-go/deepseek-v4.1-flash',
      compaction: { enabled: true, thresholdPercent: 85 },
    });
    const conversationId = (await core.conversations.create({ conversationId: randomUUID() })).conversationId;
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId,
      requestId: randomUUID(),
      message: 'We are checking unrestricted reasoning output tokens during introspection and sleep.',
    });
    await settled(core, conversationId);
    now += 30_000;
    await ctx.use('pulse').drainDue();
    await ctx.use('pulse').commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Seed sleep episode and curiosity',
      ops: [
        ...typedFactOps('unbounded-fact', {
          fact: 'Synthetic sleep evidence for reasoning output check.',
          created_at: now,
          evidence: { conversationId, requestId: 'sleep-evidence', quote: 'Synthetic sleep evidence for reasoning output check.' },
        }),
        {
          module: 'self',
          op: 'dispositions',
          id: '["disp-unbounded"]',
          before: null,
          after: {
            id: 'disp-unbounded',
            kind: 'habit',
            statement: 'I avoid artificial caps.',
            strength: 0.7,
            status: 'held',
            support: '[]',
            counter: '[]',
            first_seen: now,
            updated_at: now,
            last_evidence_at: now,
          },
        },
        {
          module: 'pulse',
          op: 'curiosities',
          id: '["unbounded-curiosity"]',
          before: null,
          after: {
            id: 'unbounded-curiosity',
            question: 'Does sleep avoid artificial maxTokens caps?',
            origin_conversation: null,
            origin_request: null,
            intensity: 1,
            status: 'open',
            exploration: null,
            created_at: now,
            updated_at: now,
          },
        },
      ],
    });
    await ctx.use('pulse').commit({
      origin: 'sleep',
      kind: 'sleep_reflect',
      sleep: { id: 'seed-pending-disp-unbounded', phase: 2 },
      summary: 'Seed pending candidate verdict',
      ops: [],
      rejected: [{ op: { module: 'self', op: 'review', id: 'disp-unbounded', before: null, after: null }, reason: 'missing_candidate_verdict' }],
    });
    now += 86_400_000;
    await ctx.use('pulse').drainDue();
    assert.equal(ctx.use('pulse').sleeps().at(-1)!.state, 'completed');
    // Introspection + sleep phase 1 (consolidation) + phase 2 (review) + phase 4 (presence)
    assert.equal(wireMaxTokens.length, 4);
    assert.deepEqual(
      wireMaxTokens,
      [modelMaxTokens, modelMaxTokens, modelMaxTokens, modelMaxTokens],
      'all background mind calls must pass model.maxTokens rather than 2000/6000',
    );
  } finally {
    await core.close();
    await gatewayServer.close();
    await rm(root, { recursive: true, force: true });
  }
});
