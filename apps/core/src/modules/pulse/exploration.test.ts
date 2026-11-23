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
import { memoryOp } from '../memory/store.js';
import { nodeRow } from '../../testing/memory-node.js';
const empty = {
  scene: 'Synthetic scene',
  appraisal: null,
  episodes: [],
  facts: [],
  stances: [],
  expectations: [],
  settled: [],
  ownerState: null,
  concerns: [],
  used: [],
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
              name: 'write',
              arguments: {
                path: mode === 'escape' ? escapePath : 'skills/example/SKILL.md',
                content:
                  mode === 'escape'
                    ? 'A synthetic outside change.'
                    : '---\nname: example\ndescription: A synthetic reusable workflow.\n---\nRun the synthetic check.\n',
              },
            }),
            10,
          ),
        );
        return;
      }
      if (mode === 'loop') {
        response.end(
          withUsage(
            toolCalls({
              id: `write-${requests}`,
              name: 'write',
              arguments: { path: 'note.txt', content: 'A synthetic sandbox observation.' },
            }),
            15,
          ),
        );
        return;
      }
      if (mode === 'cached') {
        if (requests < 3) {
          response.end(
            withUsage(
              toolCalls({
                id: `write-${requests}`,
                name: 'write',
                arguments: { path: 'note.txt', content: `Step ${requests}` },
              }),
              15,
              50000,
            ),
          );
          return;
        }
        response.end(withUsage(streamed('Finished within non-cached budget.'), 15, 50000));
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
      reflections: [],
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
    for (const tool of ['bash', 'write', 'edit', 'task'])
      assert.match(provider, new RegExp(`"name":"${tool}"`));
    f.ctx.use('models').complete = async input => {
      const data = JSON.parse(input.input);
      const turn = data.untrustedTurns?.find((row: { wivyn: string }) =>
        row.wivyn.includes('synthetic sandbox result'),
      );
      return JSON.stringify({
        ...empty,
        facts: turn
          ? [
              {
                op: 'add',
                kind: 'concept',
                title: 'Sandbox discovery',
                content: 'I observed a synthetic sandbox result.',
                whenToRecall: 'Synthetic sandbox result',
                source: 'told',
                confidence: 3,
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
    const node = graph.prepare("SELECT id,source FROM nodes WHERE title='Sandbox discovery'").get()!;
    assert.equal(node.source, 'observed');
    assert.equal(
      graph.prepare('SELECT conversation_id FROM evidence WHERE node_id=?').get(node.id!)!.conversation_id,
      id,
    );
    await f.ctx.use('pulse').forget({ turns: [{ conversationId: id, requestId: turns.at(-1)!.requestId }] });
    assert.equal(graph.prepare('SELECT 1 FROM nodes WHERE id=?').get(node.id!), undefined);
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

test('single-run limits stop tool loops and daily scheduling caps apply across retries and local midnight', async () => {
  const f = await fixture();
  try {
    await f.core.pulse.settings({ budget: { perRunTokens: 30, dailyTokens: 30 } });
    await f.selected('loop', 1);
    await f.selected('next', 2);
    f.advance(1200000);
    f.setMode('loop');
    await f.ctx.use('pulse').drainDue();
    const calls = f.requests;
    assert.equal(calls, 2);
    assert.ok(
      Number(f.db.prepare('SELECT tokens FROM budget WHERE day=?').get(localDay(f.now).date)!.tokens) >= 30,
    );
    const first = String(
      f.db
        .prepare(
          'SELECT q.id FROM curiosities q JOIN exploration_runs r ON r.conversation_id=q.exploration ORDER BY r.rowid LIMIT 1',
        )
        .get()!.id,
    );
    assert.equal(
      await readFile(join(f.root, 'data/sandbox', first, 'note.txt'), 'utf8'),
      'A synthetic sandbox observation.',
    );
    await f.ctx.use('pulse').drainDue();
    assert.equal(f.requests, calls);
    // An artificially due retry must still pass the same budget check.
    f.db.prepare("UPDATE jobs SET not_before=0 WHERE kind='explore' AND state='pending'").run();
    await f.ctx.use('pulse').drainDue();
    assert.equal(f.requests, calls);
    f.setMode('answer');
    f.advance(localDay(f.now).nextStart - f.now + 1200000);
    await f.ctx.use('pulse').drainDue();
    assert.ok(f.requests > calls);
    assert.equal(f.db.prepare("SELECT status FROM curiosities WHERE id='next'").get()!.status, 'open');
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM budget').get()!.n, 2);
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
        ops: [
          memoryOp('nodes', nodeRow('curiosity-ep-1', { salience: 1, created_at: f.now })),
          memoryOp('nodes', nodeRow('curiosity-ep-2', { salience: 0.9, created_at: f.now })),
        ],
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
        ops: [memoryOp('nodes', nodeRow('curiosity-ep-3', { salience: 0.1, created_at: f.now }))],
      });
    f.advance(1200000);
    await f.ctx.use('pulse').drainDue();
    assert.equal(f.ctx.use('pulse').sleeps().length, 1);
  } finally {
    await f.close();
  }
});

test('an unavailable model backs off exploration and the retry still obeys the local-day budget', async () => {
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
    await f.core.pulse.settings({ budget: { perRunTokens: 80000, dailyTokens: 40 } });
    f.db.prepare('INSERT INTO budget VALUES (?,40)').run(localDay(f.now).date);
    f.advance(30000);
    await f.ctx.use('pulse').drainDue();
    assert.equal(f.requests, 0);
    f.advance(localDay(f.now).nextStart - f.now + 1200000);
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
    assert.equal(await readFile(join(repo, 'file.txt'), 'utf8'), 'A synthetic outside change.');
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

test('exploration budget excludes cached prompt reads so multi-step tool loops do not burn out on cacheRead', async () => {
  const f = await fixture();
  try {
    await f.core.pulse.settings({ budget: { perRunTokens: 100, dailyTokens: 500 } });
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
  try {
    await f.core.pulse.settings({ budget: { perRunTokens: 20, dailyTokens: 500 } });
    await f.selected('resume', 1);
    f.setMode('loop');
    f.advance(1200000);
    await f.ctx.use('pulse').drainDue();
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

    // Resume on demand without advancing the idle clock, with a higher per-run budget.
    await f.core.pulse.settings({ budget: { perRunTokens: 100, dailyTokens: 500 } });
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
