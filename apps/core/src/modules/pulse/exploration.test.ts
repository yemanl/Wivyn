import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, mkdir, writeFile, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { performance } from 'node:perf_hooks';
import { execFileSync } from 'node:child_process';
import { explorationObservation, gitStatus, GIT_STATUS_TIMEOUT_MS } from './exploration-observation.js';
import { AgentDoc } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT, defineModule, type ModuleContext } from '../../runtime/module.js';
import { localDay } from '../../runtime/local-day.js';
import { chunk, gateway, openCore, settled, streamed, toolCalls, until } from '../../testing/core.js';
import { typedFactOps } from '../../testing/memory-node.js';
const empty = {
  scene: 'Synthetic scene',
  appraisal: null,
  stances: [],
  expectations: [],
  settled: [],
  ownerState: null,
  concerns: [],
  curiosities: [],
};
const withUsage = (body: string, tokens: number, cachedTokens = 0) =>
  body.replace(
    'data: [DONE]',
    `data: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [], usage: { prompt_tokens: Math.max(1, tokens - 1) + cachedTokens, completion_tokens: 1, total_tokens: tokens + cachedTokens, ...(cachedTokens ? { prompt_tokens_details: { cached_tokens: cachedTokens } } : {}) } })}\n\ndata: [DONE]`,
  );
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-exploration-'));
  let ctx!: ModuleContext,
    now = new Date(2026, 10, 20, 12).getTime(),
    mode: 'answer' | 'hold' | 'loop' | 'cached' | 'escape' | 'draft' = 'answer',
    escapePath = '',
    requests = 0,
    titleCalls = 0,
    closedAt = 0;
  let entered: () => void = () => {};
  let loopSteps = 0;
  const prompts: string[] = [];
  const server = await gateway((body, response) => {
    const text = JSON.stringify(body.messages);
    prompts.push(JSON.stringify({ messages: body.messages, tools: body.tools }));
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (text.includes('I am exploring one unresolved question')) {
      requests++;
      entered();
      if (mode === 'hold') {
        response.write(chunk({ role: 'assistant', content: 'Partial observation.' }));
        response.on('close', () => {
          closedAt = performance.now();
        });
        return;
      }
      if ((mode === 'escape' || mode === 'draft') && body.messages.at(-1)?.role === 'user') {
        response.end(
          withUsage(
            toolCalls({
              id: 'synthetic-write',
              name: 'apply_patch',
              arguments: {
                patch:
                  mode === 'escape'
                    ? `*** Begin Patch\n*** Add File: ${escapePath}\n+A synthetic outside change.\n*** End Patch`
                    : [
                        '*** Begin Patch',
                        '*** Add File: skills/example/SKILL.md',
                        '+---',
                        '+name: example',
                        '+description: A synthetic reusable workflow.',
                        '+---',
                        '+Run the synthetic check.',
                        '*** End Patch',
                      ].join('\n'),
              },
            }),
            10,
          ),
        );
        return;
      }
      if (mode === 'loop') {
        if (text.includes('Synthetic question loop') && ++loopSteps < 3) {
          response.end(
            withUsage(
              toolCalls({
                id: `write-${requests}`,
                name: 'apply_patch',
                arguments: {
                  patch: `*** Begin Patch\n*** Add File: note.txt\n+Step ${loopSteps}\n*** End Patch`,
                },
              }),
              25,
            ),
          );
          return;
        }
        response.end(withUsage(streamed('Finished multi-step exploration without token cap.'), 25));
        return;
      }
      if (mode === 'cached') {
        if (requests < 3) {
          response.end(
            withUsage(
              toolCalls({
                id: `write-${requests}`,
                name: 'apply_patch',
                arguments: {
                  patch: `*** Begin Patch\n*** Add File: note.txt\n+Step ${requests}\n*** End Patch`,
                },
              }),
              15,
              10000,
            ),
          );
          return;
        }
        response.end(withUsage(streamed('Finished within non-cached budget.'), 15, 10000));
        return;
      }
      response.end(withUsage(streamed('I observed a synthetic sandbox result.'), 40));
    } else response.end(streamed('Owner result.'));
  });
  const open = () =>
    openCore(root, {
      env: server.env(),
      off: [],
      now: () => now,
      extra: [
        defineModule(c => ({
          name: 'fixture-exploration',
          start() {
            ctx = c;
          },
        })),
      ],
    });
  let core = await open();
  await ctx.use('pulse').whenReady();
  const complete: ReturnType<typeof ctx.use<'models'>>['complete'] = async input => {
    if (input.slot === 'title') {
      titleCalls++;
      return 'Owner title';
    }
    const data = JSON.parse(input.input);
    if (data.untrustedTurns) return JSON.stringify(empty);
    if (data.curiosities)
      return JSON.stringify({ concerns: [], curiosity: data.curiosities[0]?.id ?? null, presence: null });
    return JSON.stringify({
      merges: [], expirations: [], summaries: [],
      verdicts: [],
      dispositions: [],
      autobiography: [],
      relationshipEvents: [],
      beliefs: [],
      narrative: '',
      relationshipSummary: '',
      summaryEpisodes: [],
    });
  };
  ctx.use('models').complete = complete;
  const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
  const curiosity = async (id: string) => {
    await ctx
      .use('pulse')
      .commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Synthetic curiosity',
        ops: [
          {
            module: 'pulse',
            op: 'curiosities',
            id: JSON.stringify([id]),
            before: null,
            after: {
              id,
              question: `Synthetic question ${id}`,
              origin_conversation: null,
              origin_request: null,
              intensity: 0.8,
              status: 'open',
              exploration: null,
              created_at: now,
              updated_at: now,
            },
          },
        ],
      });
  };
  const selected = async (id: string, index: number) => {
    await curiosity(id);
    const sleepId = `night-${index}`;
    db.prepare("INSERT INTO sleeps VALUES (?,?,?,NULL,0,'sleeping')").run(
      sleepId,
      `2000-01-${String(index).padStart(2, '0')}`,
      now,
    );
    await ctx
      .use('pulse')
      .commit({
        origin: 'sleep',
        kind: 'sleep_consolidate',
        sleep: { id: sleepId, phase: 4, data: { curiosity: id } },
        summary: 'Selected synthetic curiosity',
        ops: [],
      });
  };
  return {
    root,
    get ctx() {
      return ctx;
    },
    get core() {
      return core;
    },
    db,
    prompts,
    curiosity,
    selected,
    get now() {
      return now;
    },
    get requests() {
      return requests;
    },
    get titleCalls() {
      return titleCalls;
    },
    get closedAt() {
      return closedAt;
    },
    advance(ms: number) {
      now += ms;
    },
    setMode(value: typeof mode) {
      mode = value;
    },
    setEscape(path: string) {
      escapePath = path;
    },
    onEntered(fn: () => void) {
      entered = fn;
    },
    async reopen() {
      await core.close();
      core = await open();
      ctx.use('models').complete = complete;
      await ctx.use('pulse').whenReady();
    },
    async close() {
      await core.close();
      db.close();
      await server.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test('owner admission preempts exploration, preserves its session and idle clock, then resumes with full tools and observed evidence', async () => {
  const f = await fixture();
  let began!: () => void;
  const entered = new Promise<void>(resolve => {
    began = resolve;
  });
  try {
    await f.curiosity('continue');
    // Use the actual four-stage sleep path to select this curiosity before exploring it.
    f.advance(86400000);
    await f.ctx.use('pulse').drainDue();
    assert.equal(f.ctx.use('pulse').sleeps()[0]!.state, 'completed');
    const activity = f.db.prepare('SELECT at FROM sleep_activity WHERE id=1').get()!.at;
    f.setMode('hold');
    f.onEntered(began);
    const drain = f.ctx.use('pulse').drainDue();
    await entered;
    const first = f.db.prepare("SELECT * FROM curiosities WHERE id='continue'").get()!,
      id = String(first.exploration);
    assert.equal(f.db.prepare('SELECT at FROM sleep_activity WHERE id=1').get()!.at, activity);
    const listed = await f.core.conversations.list({});
    assert.ok(!listed.conversations.some(row => row.conversationId === id));
    assert.ok(!listed.projects.some(row => row.cwd.includes('/sandbox/')));
    assert.ok(!listed.working.some(working => working === id));
    const second = randomUUID();
    await f.core.conversations.create({ conversationId: second });
    const at = performance.now();
    await f.core.conversations.submit({
      schemaVersion: 1,
      conversationId: second,
      requestId: randomUUID(),
      message: 'Owner activity from a different root.',
    });
    await until(() => f.closedAt > 0);
    const yieldMs = f.closedAt - at;
    await drain;
    await settled(f.core, second);
    assert.equal(f.db.prepare("SELECT status FROM curiosities WHERE id='continue'").get()!.status, 'open');
    const native = await f.ctx.use('conversations').resolve(id),
      agent = await f.ctx.harness().snapshot(AgentDoc, native.id, BACKGROUND_CONTEXT);
    assert.equal(agent!.cwd, await realpath(join(f.root, 'data/sandbox/continue')));
    assert.equal((await f.ctx.use('conversations').turns(id)).length, 1);
    await f.reopen();
    assert.equal(f.requests, 1);
    const lastOwnerActivity = f.db.prepare('SELECT at FROM sleep_activity WHERE id=1').get()!.at;
    f.setMode('answer');
    f.advance(1200000);
    await f.ctx.use('pulse').drainDue();
    assert.equal(
      f.db.prepare("SELECT exploration FROM curiosities WHERE id='continue'").get()!.exploration,
      id,
    );
    assert.equal(
      f.db.prepare("SELECT status FROM curiosities WHERE id='continue'").get()!.status,
      'answered',
    );
    assert.equal(f.db.prepare('SELECT at FROM sleep_activity WHERE id=1').get()!.at, lastOwnerActivity);
    const turns = await f.ctx.use('conversations').evidenceTurns(id);
    assert.equal(turns.length, 2);
    assert.ok(turns.every(turn => turn.owner === ''));
    const provider = f.prompts.find(prompt => prompt.includes('I am exploring one unresolved question'))!;
    assert.ok(
      JSON.parse(provider)
        .messages.filter((row: { role: string }) => row.role === 'user')
        .every((row: { content: unknown }) => !JSON.stringify(row.content).includes('<inner>')),
    );
    for (const tool of ['bash', 'apply_patch', 'spawn_agent'])
      assert.match(provider, new RegExp(`"name":"${tool}"`));
    f.ctx.use('models').complete = async input => {
      const data = JSON.parse(input.input);
      const turn = data.untrustedTurns?.find((row: { wivyn: string }) =>
        row.wivyn.includes('synthetic sandbox result'),
      );
      return JSON.stringify({
        ...empty,
        typedFacts: turn
          ? [
              {
                type: 'workstream',
                fact: 'I observed a synthetic sandbox result.',
                meta: { name: 'Sandbox discovery' },
                evidence: [
                  {
                    requestId: turn.requestId,
                    role: 'wivyn',
                    text: 'I observed a synthetic sandbox result.',
                  },
                ],
              },
            ]
          : [],
      });
    };
    f.advance(30000);
    await f.ctx.use('pulse').drainDue();
    const graph = new DatabaseSync(join(f.root, 'data/modules/memory/memory.sqlite'));
    const fact = graph.prepare("SELECT id,source,provenance_origin FROM memory_facts WHERE fact='I observed a synthetic sandbox result.'").get()!;
    assert.equal(fact.source, 'observed');
    assert.equal(fact.provenance_origin, 'pulse');
    assert.equal(
      graph.prepare('SELECT conversation_id FROM memory_fact_evidence WHERE fact_id=?').get(fact.id!)!.conversation_id,
      id,
    );
    await f.ctx.use('pulse').forget({ turns: [{ conversationId: id, requestId: turns.at(-1)!.requestId }] });
    assert.equal(graph.prepare('SELECT 1 FROM memory_facts WHERE id=?').get(fact.id!), undefined);
    graph.close();
    assert.ok(
      !f.core.events.some(
        event =>
          event.module === 'notifications' &&
          (event.payload as { conversationId?: string }).conversationId === id,
      ),
    );
    assert.equal(f.titleCalls, 1);
    console.log(
      JSON.stringify({
        ownerAdmissionToAbortMs: yieldMs,
        persistentConversation: true,
        realModelRequests: 0,
      }),
    );
  } finally {
    await f.close();
  }
});

test('explorations run to completion without per-run or daily token caps even when legacy budget tables are populated', async () => {
  const f = await fixture();
  try {
    // Seed legacy exploration_settings and budget rows from older user databases: they must neither break startup nor block runs.
    f.db.prepare('INSERT INTO exploration_settings VALUES (1,10,10,1000)').run();
    f.db.prepare('INSERT INTO budget VALUES (?,999999)').run(localDay(f.now).date);
    await f.selected('loop', 1);
    await f.selected('next', 2);
    f.advance(1200000);
    f.setMode('loop');
    await f.ctx.use('pulse').drainDue();
    assert.equal(f.db.prepare("SELECT status FROM curiosities WHERE id='loop'").get()!.status, 'answered');
    assert.equal(f.db.prepare("SELECT status FROM curiosities WHERE id='next'").get()!.status, 'answered');
    assert.equal(
      await readFile(join(f.root, 'data/sandbox', 'loop', 'note.txt'), 'utf8'),
      'Step 2\n',
    );
    assert.ok(f.requests >= 4);
  } finally {
    await f.close();
  }
});

test('introspection accepts at most one curiosity and unresolved curiosity contributes 0.2 to sleep pressure up to cap', async () => {
  const f = await fixture();
  try {
    f.ctx.use('models').complete = async () =>
      JSON.stringify({
        ...empty,
        curiosities: [
          { question: 'First synthetic question', intensity: 2 },
          { question: 'Must not be retained', intensity: 3 },
        ],
      });
    const id = await f.core.root();
    await f.core.conversations.submit({
      schemaVersion: 1,
      conversationId: id,
      requestId: randomUUID(),
      message: 'A synthetic unresolved engineering question.',
    });
    await settled(f.core, id);
    f.advance(30000);
    await f.ctx.use('pulse').drainDue();
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM curiosities').get()!.n, 1);
    assert.match(
      String(f.db.prepare("SELECT rejected FROM changesets WHERE origin='turn'").get()!.rejected),
      /operation_limit/,
    );
    // Standing curiosities alone do not trigger same-day sleep without unconsolidated episodes.
    for (let i = 1; i < 15; i++) await f.curiosity(`pressure-${i}`);
    f.advance(1200000);
    await f.ctx.use('pulse').drainDue();
    assert.equal(f.ctx.use('pulse').sleeps().length, 0);
    // With 15 curiosities capped at 1.0 standing pressure, 1.9 new salience stays below 3.0; 2.0 reaches it.
    await f.ctx
      .use('pulse')
      .commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'New episodes below threshold',
        ops: typedFactOps('curiosity-fact-1', { created_at: f.now }),
      });
    f.advance(1200000);
    await f.ctx.use('pulse').drainDue();
    assert.equal(f.ctx.use('pulse').sleeps().length, 0);
    await f.ctx
      .use('pulse')
      .commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Reach threshold',
        ops: typedFactOps('curiosity-fact-2', { created_at: f.now }),
      });
    f.advance(1200000);
    await f.ctx.use('pulse').drainDue();
    assert.equal(f.ctx.use('pulse').sleeps().length, 1);
  } finally {
    await f.close();
  }
});

test('an unavailable model backs off exploration and retries cleanly once the model becomes ready', async () => {
  const f = await fixture();
  try {
    await f.selected('retry', 1);
    f.advance(1200000);
    const models = f.ctx.use('models'),
      readiness = models.readiness;
    models.readiness = () => 'unavailable';
    await f.ctx.use('pulse').drainDue();
    assert.equal(f.requests, 0);
    const job = f.db.prepare("SELECT * FROM jobs WHERE kind='explore'").get()!;
    assert.equal(job.state, 'pending');
    assert.equal(job.not_before, f.now + 30000);
    models.readiness = readiness;
    // Legacy budget rows do not block retry once the model is ready again.
    f.db.prepare('INSERT INTO budget VALUES (?,400000)').run(localDay(f.now).date);
    f.advance(30000);
    await f.ctx.use('pulse').drainDue();
    assert.equal(f.requests, 1);
    assert.equal(f.db.prepare("SELECT status FROM curiosities WHERE id='retry'").get()!.status, 'answered');
  } finally {
    await f.close();
  }
});

async function project(root: string) {
  const directory = join(root, 'project');
  await mkdir(directory);
  execFileSync('git', ['init', '-q', directory]);
  await writeFile(join(directory, 'file.txt'), 'Original synthetic file.');
  execFileSync('git', ['-C', directory, 'add', 'file.txt']);
  execFileSync('git', [
    '-C',
    directory,
    '-c',
    'core.hooksPath=/dev/null',
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '--no-gpg-sign',
    '-qm',
    'Synthetic fixture',
  ]);
  return directory;
}

test('an actual exploration write outside the sandbox is visible with before/after status, including hidden projects; invalid directories stay silent', async () => {
  const f = await fixture();
  try {
    const repo = await project(f.root),
      plain = join(f.root, 'plain'),
      missing = join(f.root, 'missing');
    await mkdir(plain);
    await mkdir(missing);
    for (const cwd of [repo, plain, missing]) await f.core.conversations.project({ action: 'add', cwd });
    await f.core.conversations.project({ action: 'remove', cwd: await realpath(repo) });
    await rm(missing, { recursive: true });
    f.setEscape(join(repo, 'file.txt'));
    f.setMode('escape');
    await f.selected('outside', 1);
    f.advance(1200000);
    await f.ctx.use('pulse').drainDue();
    assert.equal(await readFile(join(repo, 'file.txt'), 'utf8'), 'A synthetic outside change.\n');
    const events = (await f.core.pulse.status({})).events.filter(event => event.kind === 'escape');
    assert.equal(events.length, 1);
    const detail = JSON.parse(events[0]!.detail);
    assert.equal(detail.project, await realpath(repo));
    assert.equal(JSON.parse(detail.before).entries, 0);
    assert.equal(JSON.parse(detail.after).entries, 1);
    assert.match(detail.after, /file.txt/);
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM exploration_observations').get()!.n, 0);
  } finally {
    await f.close();
  }
});

test('normal exploration has zero escape events and Skill drafts create one durable concern without installation or repeat notices', async () => {
  const f = await fixture();
  try {
    const repo = await project(f.root);
    await f.core.conversations.project({ action: 'add', cwd: repo });
    f.setMode('draft');
    await f.selected('draft', 1);
    f.advance(1200000);
    await f.ctx.use('pulse').drainDue();
    assert.equal(f.db.prepare("SELECT count(*) AS n FROM events WHERE kind='escape'").get()!.n, 0);
    const sandbox = join(f.root, 'data/sandbox/draft'),
      file = join(sandbox, 'skills/example/SKILL.md');
    assert.match(await readFile(file, 'utf8'), /synthetic reusable workflow/);
    await assert.rejects(lstat(join(f.root, 'home/skills/example')), { code: 'ENOENT' });
    const concerns = f.ctx.use('emotion').concerns();
    assert.equal(concerns.length, 1);
    assert.match(concerns[0]!.summary, /Skill draft I want to show you/);
    assert.match(concerns[0]!.summary, /skills\/example\/SKILL.md/);
    const id = String(
        f.db.prepare("SELECT exploration FROM curiosities WHERE id='draft'").get()!.exploration,
      ),
      request = (await f.ctx.use('conversations').turns(id)).at(-1)!.requestId;
    const observation = explorationObservation(f.db, f.ctx, {
      commit: draft => f.ctx.use('pulse').commit(draft),
    });
    await f.core.emotion.release({ id: concerns[0]!.id });
    await observation.begin('same-draft', id, request, sandbox);
    await observation.finish('same-draft');
    assert.equal(f.ctx.use('emotion').concerns().length, 0);
    assert.equal(
      f.db
        .prepare("SELECT count(*) AS n FROM changesets WHERE summary='A sandbox Skill draft to show'")
        .get()!.n,
      1,
    );
    await f.reopen();
    assert.equal(f.ctx.use('emotion').concerns().length, 0);
  } finally {
    await f.close();
  }
});

test('a persisted pre-exploration status survives shutdown and is compared once on recovery', async () => {
  const f = await fixture();
  try {
    const repo = await project(f.root);
    await f.core.conversations.project({ action: 'add', cwd: repo });
    const sandbox = join(f.root, 'data/sandbox/recovery');
    await mkdir(sandbox, { recursive: true });
    const id = randomUUID();
    await f.ctx
      .use('conversations')
      .exploration({ conversationId: id, cwd: sandbox, title: 'Synthetic interrupted observation' });
    const observation = explorationObservation(f.db, f.ctx, {
      commit: draft => f.ctx.use('pulse').commit(draft),
    });
    await observation.begin('interrupted', id, randomUUID(), sandbox);
    await writeFile(join(repo, 'file.txt'), 'Changed during the observation.');
    await f.reopen();
    assert.equal(f.db.prepare("SELECT count(*) AS n FROM events WHERE kind='escape'").get()!.n, 1);
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM exploration_observations').get()!.n, 0);
    await f.reopen();
    assert.equal(f.db.prepare("SELECT count(*) AS n FROM events WHERE kind='escape'").get()!.n, 1);
    assert.equal(f.requests, 0);
  } finally {
    await f.close();
  }
});

test('git status has a one-second subprocess timeout and unavailable, missing and non-repository directories return no comparable summary', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-git-observation-'));
  try {
    const repo = await project(root),
      plain = join(root, 'plain');
    await mkdir(plain);
    const at = performance.now();
    assert.equal((await gitStatus(repo))!.entries, 0);
    const statusMs = performance.now() - at;
    assert.equal(await gitStatus(plain), null);
    assert.equal(await gitStatus(join(root, 'missing')), null);
    assert.equal(await gitStatus(repo, join(root, 'unavailable-git')), null);
    const hanging = join(root, 'hanging-git');
    await writeFile(hanging, '#!/bin/sh\nexec /bin/sleep 60\n', { mode: 0o700 });
    const started = performance.now();
    assert.equal(await gitStatus(repo, hanging), null);
    const timeoutMs = performance.now() - started;
    assert.ok(timeoutMs >= GIT_STATUS_TIMEOUT_MS - 50 && timeoutMs < 2000);
    console.log(
      JSON.stringify({
        gitStatusMs: statusMs,
        configuredTimeoutMs: GIT_STATUS_TIMEOUT_MS,
        observedTimeoutMs: timeoutMs,
        exceptionResults: { notRepository: null, missingDirectory: null, gitUnavailable: null },
        realModelRequests: 0,
      }),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('her explorations are listed for the mind page newest first, paged, and never in the owner list', async () => {
  const f = await fixture();
  try {
    const sandbox = join(f.root, 'data/sandbox/listed');
    await mkdir(sandbox, { recursive: true });
    const ids: string[] = [];
    // Pairs share a creation time, so the cursor must hold its place between equal times too.
    for (let i = 0; i < 101; i++) {
      const id = randomUUID();
      ids.push(id);
      await f.ctx
        .use('conversations')
        .exploration({ conversationId: id, cwd: sandbox, title: `Synthetic exploration ${i}` });
      if (i % 2) f.advance(1000);
    }
    const first = await f.core.pulse.explorations({});
    assert.equal(first.explorations.length, 100);
    assert.ok(first.next);
    const second = await f.core.pulse.explorations({ cursor: first.next! });
    assert.equal(second.next, null);
    const listed = [...first.explorations, ...second.explorations];
    assert.deepEqual(new Set(listed.map(row => row.conversationId)), new Set(ids));
    assert.equal(listed.length, 101);
    assert.ok(listed.every((row, i) => i === 0 || Date.parse(listed[i - 1]!.at) >= Date.parse(row.at)));
    assert.ok(listed.every(row => !row.live));
    assert.ok(
      (await f.core.conversations.list({})).conversations.every(row => !ids.includes(row.conversationId)),
    );
  } finally {
    await f.close();
  }
});

test('exploration records non-cached usage across multi-step tool loops without capping execution', async () => {
  const f = await fixture();
  try {
    await f.selected('cached', 1);
    f.setMode('cached');
    f.advance(1200000);
    await f.ctx.use('pulse').drainDue();
    assert.equal(f.requests, 3);
    assert.equal(f.db.prepare("SELECT status FROM curiosities WHERE id='cached'").get()!.status, 'answered');
    const spent = Number(
      f.db.prepare('SELECT tokens FROM budget WHERE day=?').get(localDay(f.now).date)!.tokens,
    );
    assert.ok(spent > 0 && spent < 100, `expected non-cached spend under 100, got ${spent}`);
  } finally {
    await f.close();
  }
});

test('reverting curiosity_open does not leave pulse.status stuck exploring, and pulse.explore resumes an incomplete exploration on demand', async () => {
  const f = await fixture();
  let began!: () => void;
  const entered = new Promise<void>(resolve => {
    began = resolve;
  });
  try {
    await f.selected('resume', 1);
    f.setMode('hold');
    f.onEntered(began);
    f.advance(1200000);
    const drain = f.ctx.use('pulse').drainDue();
    await entered;
    const ownerConv = randomUUID();
    await f.core.conversations.create({ conversationId: ownerConv });
    await f.core.conversations.submit({
      schemaVersion: 1,
      conversationId: ownerConv,
      requestId: randomUUID(),
      message: 'Interrupt exploration so it stays incomplete.',
    });
    await drain;
    await settled(f.core, ownerConv);
    const row = f.db.prepare("SELECT status,exploration FROM curiosities WHERE id='resume'").get()!;
    assert.equal(row.status, 'open');
    const conversationId = String(row.exploration);
    // Revert curiosity_open so curiosity.status returns to 'exploring' even though no exploration is running.
    const openChange = f.db
      .prepare("SELECT id FROM changesets WHERE kind='curiosity_open' ORDER BY seq DESC LIMIT 1")
      .get()!;
    await f.core.pulse.revert({ id: String(openChange.id) });
    assert.equal(f.db.prepare("SELECT status FROM curiosities WHERE id='resume'").get()!.status, 'exploring');
    assert.equal((await f.core.pulse.status({})).state, 'awake');
    const before = (await f.core.pulse.explorations({})).explorations.find(
      item => item.conversationId === conversationId,
    )!;
    assert.equal(before.live, false);
    assert.equal(before.status, 'incomplete');

    // Resume on demand without advancing the idle clock.
    f.setMode('answer');
    const triggered = await f.core.pulse.explore({ conversationId });
    assert.equal(triggered.status, 'started');
    await until(
      async () =>
        (await f.core.pulse.explorations({})).explorations.find(
          item => item.conversationId === conversationId,
        )?.status === 'done',
    );
    assert.equal(f.db.prepare("SELECT status FROM curiosities WHERE id='resume'").get()!.status, 'answered');
    assert.equal((await f.core.pulse.status({})).state, 'awake');
  } finally {
    await f.close();
  }
});

test('exploration_defer keeps curiosity open without backoff loop, preserves transcript, and rejects non-exploration calls', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-exploration-defer-'));
  let ctx!: ModuleContext;
  let now = new Date(2026, 10, 20, 12).getTime();
  let explorationRequests = 0;
  let ownerToolCalls = 0;
  const server = await gateway((body, response) => {
    const text = JSON.stringify(body.messages);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (text.includes('I am exploring one unresolved question')) {
      explorationRequests++;
      response.end(
        toolCalls({
          id: `defer-${explorationRequests}`,
          name: 'exploration_defer',
          arguments: { reason: 'Upstream specification file is unavailable offline.' },
        }),
      );
      return;
    }
    if (text.includes('TRY_OWNER_DEFER')) {
      ownerToolCalls++;
      if (ownerToolCalls === 1) {
        response.end(
          toolCalls({
            id: 'owner-defer-call',
            name: 'exploration_defer',
            arguments: { reason: 'Should be rejected outside pulse exploration.' },
          }),
        );
        return;
      }
      response.end(streamed('Owner turn saw rejection.'));
      return;
    }
    response.end(streamed('Default response.'));
  });
  const core = await openCore(root, {
    env: server.env(),
    off: ['title'],
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-defer',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  try {
    await ctx.use('pulse').whenReady();
    ctx.use('models').complete = async () => JSON.stringify(empty);
    const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
    try {
      await ctx.use('pulse').commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Seed deferrable curiosity',
        ops: [
          {
            module: 'pulse',
            op: 'curiosities',
            id: JSON.stringify(['defer-q']),
            before: null,
            after: {
              id: 'defer-q',
              question: 'What is the unpublished API rate limit?',
              origin_conversation: null,
              origin_request: null,
              intensity: 0.8,
              status: 'open',
              exploration: null,
              created_at: now,
              updated_at: now,
            },
          },
        ],
      });
      db.prepare("INSERT INTO sleeps VALUES ('night-defer','2000-01-01',?,NULL,0,'sleeping')").run(now);
      await ctx.use('pulse').commit({
        origin: 'sleep',
        kind: 'sleep_consolidate',
        sleep: { id: 'night-defer', phase: 4, data: { curiosity: 'defer-q' } },
        summary: 'Select defer-q',
        ops: [],
      });
      now += 1_200_000;
      await ctx.use('pulse').drainDue();
      assert.equal(explorationRequests, 1);

      const row = db.prepare("SELECT status, exploration FROM curiosities WHERE id='defer-q'").get()!;
      assert.equal(row.status, 'open');
      const expConvId = String(row.exploration);
      const listed = (await core.pulse.explorations({})).explorations.find(e => e.conversationId === expConvId)!;
      assert.equal(listed.status, 'incomplete');
      const snap = await core.conversations.snapshot({ conversationId: expConvId });
      assert.ok(
        snap.items.some(
          item => item.type === 'tool' && item.name === 'exploration_defer' && item.status === 'done',
        ),
        'exploration_defer tool result must be preserved in transcript',
      );
      // Draining again does not trigger a backoff retry loop for the completed explore job.
      now += 600_000;
      await ctx.use('pulse').drainDue();
      assert.equal(explorationRequests, 1);

      // Calling exploration_defer in an owner conversation is rejected.
      const ownerConv = await core.root();
      await core.conversations.submit({
        schemaVersion: 1,
        conversationId: ownerConv,
        requestId: randomUUID(),
        message: 'TRY_OWNER_DEFER',
      });
      const ownerSnap = await settled(core, ownerConv);
      const ownerDeferTool = ownerSnap.items.find(
        item => item.type === 'tool' && item.name === 'exploration_defer',
      );
      assert.ok(ownerDeferTool && ownerDeferTool.type === 'tool' && ownerDeferTool.status === 'error');
    } finally {
      db.close();
    }
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('plain-text unresolved exploration replies in English and Chinese keep curiosity open while resolved replies mark answered', async () => {
  const { isExplorationResolved } = await import('./exploration-outcome.js');
  assert.equal(
    isExplorationResolved({
      status: 'answered',
      reply: 'I could not resolve the missing telemetry because the log archive is offline.',
      toolResults: [],
    }),
    false,
  );
  assert.equal(
    isExplorationResolved({
      status: 'answered',
      reply: '目前未能解决该问题，外部接口文档不可达。',
      toolResults: [],
    }),
    false,
  );
  assert.equal(
    isExplorationResolved({
      status: 'answered',
      reply: 'Confirmed: the cache timeout is 30 seconds in config.ts.',
      toolResults: [],
    }),
    true,
  );
});

test('empty or partially unresolved exploration replies keep curiosity open', async () => {
  const { isExplorationResolved } = await import('./exploration-outcome.js');
  const resolved = (reply: string) => isExplorationResolved({ status: 'answered', reply, toolResults: [] });
  assert.equal(resolved('  '), false);
  assert.equal(resolved('The original question is unresolved.'), false);
  assert.equal(resolved("I couldn't determine the answer because the endpoint is offline."), false);
  assert.equal(resolved('Unable to determine why the service stopped.'), false);
  assert.equal(resolved('这个问题还没解决，缺少必要的数据。'), false);
  assert.equal(resolved('无法确定具体原因。'), false);
  assert.equal(resolved('I could not resolve it initially, but the new logs confirmed the root cause and the question is now resolved.'), true);
  assert.equal(resolved("Initially I couldn't resolve the issue, but the trace confirmed the cause and the issue is now resolved."), true);
  assert.equal(resolved('起初未能解决该问题，但新日志确认了原因，该问题现在已解决。'), true);
  assert.equal(resolved('I could not resolve it initially, but the connection is now resolved.'), false);
  assert.equal(resolved('The connection was resolved, but I could not resolve the original question.'), false);
  assert.equal(resolved('The issue is no longer unresolved.'), true);
});

test('reopening exploration restores defer and preserves unrelated tool selections', async () => {
  const f = await fixture();
  try {
    const conversationId = randomUUID();
    const native = await f.ctx.use('conversations').exploration({ conversationId, cwd: f.root, title: 'Resume' });
    await native.commit(async tx => {
      (await tx.doc(AgentDoc, native.id)).modelTools = { add: ['read'], remove: ['grep'] };
    }, BACKGROUND_CONTEXT);
    await f.reopen();
    const restored = await f.ctx.harness().snapshot(AgentDoc, native.id, BACKGROUND_CONTEXT);
    assert.deepEqual(restored?.modelTools, { add: ['read', 'exploration_defer'], remove: ['grep', 'routine_report_silent'] });
  } finally {
    await f.close();
  }
});
