import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { modelAliases } from './model-aliases.js';
import { modelInput } from './model-input.js';
import { introspection } from './introspection.js';
import { estimateTokens } from '../../runtime/mind-tokens.js';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { openCore, gateway, streamed } from '../../testing/core.js';
import type { MindLog } from './log.js';

test('all mind identifiers round-trip, including nested JSON ID lists, without altering evidence', () => {
  const [node, turn, conversation, stance, expectation, concern, curiosity] = Array.from({ length: 7 }, () =>
    randomUUID(),
  );
  const input = {
    injectedNodes: [{ id: node }],
    untrustedTurns: [{ requestId: turn, owner: 'Exact synthetic evidence.' }],
    stances: [{ id: stance, basis: [node] }],
    pendingExpectations: [{ id: expectation, conversationId: conversation, requestId: turn }],
    concerns: [{ id: concern }],
    curiosities: [{ id: curiosity }],
    state: {
      dispositions: [{ id: stance, support: JSON.stringify([node]), counter: JSON.stringify([turn]) }],
      autobiography: [{ id: expectation, episodes: JSON.stringify([node]) }],
      relationshipEvents: [{ id: concern, episode: JSON.stringify([node]) }],
    },
  };
  const aliases = modelAliases(JSON.stringify(input)),
    projected = JSON.parse(aliases.input);
  assert.doesNotMatch(aliases.input, /[a-f0-9]{8}-[a-f0-9-]{27}/);
  assert.equal(projected.untrustedTurns[0].owner, input.untrustedTurns[0]!.owner);
  assert.deepEqual(JSON.parse(aliases.restore(aliases.input)), input);
  const output = {
    target: projected.injectedNodes[0].id,
    episodes: [projected.injectedNodes[0].id],
    links: [{ to: projected.stances[0].id }],
    presence: { source: { id: projected.concerns[0].id } },
    evidence: [{ requestId: projected.untrustedTurns[0].requestId, text: 'Exact synthetic evidence.' }],
    used: [projected.injectedNodes[0].id],
  };
  const restored = JSON.parse(aliases.restore(JSON.stringify(output)));
  assert.equal(restored.target, node);
  assert.equal(restored.links[0].to, stance);
  assert.equal(restored.presence.source.id, concern);
  assert.equal(restored.evidence[0].requestId, turn);
  const unknown = JSON.parse(aliases.restore('{"target":"i9999","links":[{"to":"i9999"}]}'));
  assert.match(unknown.target, /^[a-f0-9-]{36}$/);
  assert.equal(unknown.target, unknown.links[0].to);
  assert.equal(aliases.restore('{"target":"i1"'), '{"target":"i1"');
  const next = modelAliases(JSON.stringify({ id: turn }));
  assert.equal(JSON.parse(next.input).id, 'i1');
  assert.equal(JSON.parse(next.restore('{"id":"i1"}')).id, turn);
});

test('production completion restores IDs before durable operations and unknown-reference rejections', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-alias-journal-'));
  let ctx!: ModuleContext;
  const now = 1000,
    requestId = randomUUID();
  const core = await openCore(root, {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'alias-journal',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
  try {
    const pulse = ctx.use('pulse');
    await pulse.whenReady();
    ctx.use('models').complete = async request => {
      assert.equal(request.jsonObject, true);
      assert.doesNotMatch(request.input, new RegExp(requestId));
      const input = JSON.parse(request.input),
        id = input.untrustedTurns[0].requestId;
      return JSON.stringify({
        scene: 'Synthetic alias roundtrip',
        appraisal: null,
        episodes: [],
        facts: [
          {
            op: 'add',
            kind: 'concept',
            title: 'Synthetic fact',
            content: 'I observed the synthetic result.',
            whenToRecall: 'Synthetic result',
            source: 'observed',
            confidence: 3,
            evidence: [{ requestId: id, role: 'owner', text: 'Synthetic result arrived.' }],
          },
        ],
        stances: [{ requestId: id, op: 'none' }],
        expectations: [],
        settled: [],
        ownerState: null,
        concerns: [],
        used: ['i9999'],
      });
    };
    await introspection(db, ctx, pulse as unknown as MindLog).run({
      kind: 'introspect',
      id: 'job',
      conversationId: randomUUID(),
      signal: new AbortController().signal,
      checkpoint() {},
      runs: [
        {
          requestId,
          at: now,
          entry: 1,
          throughEntry: 1,
          tokens: 10,
          text: 'Synthetic result arrived.',
          owner: 'Synthetic result arrived.',
          wivyn: 'I see.',
          attachments: false,
          origin: 'owner',
        },
      ],
    });
    const row = db.prepare("SELECT ops,rejected FROM changesets WHERE origin='turn'").get()!;
    const ops = JSON.parse(String(row.ops)),
      rejected = JSON.parse(String(row.rejected));
    assert.equal(ops.find((op: any) => op.op === 'evidence').after.request_id, requestId);
    assert.deepEqual(
      rejected.map((r: any) => r.reason),
      ['node_not_injected'],
    );
    assert.doesNotMatch(JSON.stringify(row), /\\"i\d+\\"/);
  } finally {
    db.close();
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('JSON mode is opt-in at the models boundary and reaches the OpenAI payload', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-json-payload-'));
  let ctx!: ModuleContext;
  const seen: any[] = [];
  const server = await gateway((body, response) => {
    seen.push(body);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('{"ok":true}'));
  });
  const core = await openCore(root, {
    env: server.env(),
    extra: [
      defineModule(c => ({
        name: 'json-payload',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  try {
    for (const jsonObject of [false, true])
      assert.equal(
        await ctx
          .use('models')
          .complete({
            system: 'Return JSON only.',
            input: '{}',
            maxTokens: 10,
            timeoutMs: 1000,
            signal: new AbortController().signal,
            jsonObject,
          }),
        '{"ok":true}',
      );
    assert.equal(seen[0].response_format, undefined);
    assert.deepEqual(seen[1].response_format, { type: 'json_object' });
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('24-candidate input and the WIVYN-208 full output retain semantics with fewer estimated tokens', () => {
  const episodes = Array.from({ length: 6 }, () => randomUUID()),
    candidates = Array.from({ length: 24 }, () => randomUUID());
  const input = modelInput(
    {
      candidates: candidates.map(id => ({
        id,
        statement: 'I check synthetic results.',
        support: episodes.slice(0, 3),
        related: episodes.slice(3),
      })),
      episodes: episodes.map(id => ({ id, content: 'I observed synthetic results.' })),
      state: {
        dispositions: candidates.map(id => ({
          id,
          support: JSON.stringify(episodes.slice(0, 3)),
          counter: JSON.stringify(episodes.slice(3)),
        })),
        autobiography: [{ id: randomUUID(), episodes: JSON.stringify(episodes) }],
        relationshipEvents: [{ id: randomUUID(), episode: JSON.stringify(episodes) }],
      },
    },
    1000,
  );
  const output = {
    verdicts: candidates.map(candidate => ({
      candidate,
      decision: 'keep',
      supportingEpisodes: episodes.slice(0, 3),
      opposingEpisodes: episodes.slice(3),
    })),
    dispositions: candidates
      .slice(0, 8)
      .map(candidate => ({
        candidate,
        kind: 'habit',
        statement: 'I check synthetic results.',
        episodes: episodes.slice(0, 3),
      })),
    autobiography: candidates
      .slice(8, 16)
      .map(candidate => ({
        candidate,
        text: 'I observed synthetic results.',
        episodes: episodes.slice(0, 3),
      })),
    relationshipEvents: candidates
      .slice(16)
      .map(candidate => ({
        candidate,
        kind: 'shared_win',
        text: 'We checked synthetic results.',
        episodes: episodes.slice(0, 3),
        impact: { trust: 1, ease: 0, resonance: 1 },
      })),
    beliefs: [],
    narrative: 'I check synthetic results.',
    relationshipSummary: 'We checked synthetic results.',
    summaryEpisodes: episodes,
  };
  const aliases = modelAliases(input),
    encoded = aliases.encode(output);
  assert.deepEqual(JSON.parse(aliases.restore(aliases.input)), JSON.parse(input));
  assert.deepEqual(JSON.parse(aliases.restore(encoded)), output);
  const sizes = {
    inputBefore: estimateTokens(input),
    inputAfter: estimateTokens(aliases.input),
    outputBefore: estimateTokens(JSON.stringify(output)),
    outputAfter: estimateTokens(encoded),
  };
  assert.ok(sizes.inputAfter < sizes.inputBefore);
  assert.ok(sizes.outputAfter < sizes.outputBefore);
  console.log(JSON.stringify({ issue: 'WIVYN-209', candidates: 24, ...sizes }));
});
