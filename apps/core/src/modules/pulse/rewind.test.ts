import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { openCore, gateway, streamed, settled } from '../../testing/core.js';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { memoryOp } from '../memory/store.js';
import { nodeRow } from '../../testing/memory-node.js';
const empty = {
  scene: 'Synthetic',
  appraisal: null,
  episodes: [],
  facts: [],
  stances: [],
  expectations: [],
  settled: [],
  ownerState: null,
  concerns: [],
  used: [],
};
for (const eraseMind of [false, true])
  test(`rewind ${eraseMind ? 'erase' : 'remember'} selects individual requests inside one merged changeset and shares inherited evidence`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'wivyn-mind-rewind-'));
    let now = 1000,
      ctx!: ModuleContext;
    const model = await gateway((_body, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(streamed('Synthetic answer.'));
    });
    const core = await openCore(root, {
      env: model.env(),
      now: () => now,
      extra: [
        defineModule(c => ({
          name: 'fixture-rewind-mind',
          start() {
            ctx = c;
          },
        })),
      ],
    });
    const selfDb = new DatabaseSync(join(root, 'data/modules/self/self.sqlite')),
      emotion = new DatabaseSync(join(root, 'data/modules/emotion/emotion.sqlite')),
      journal = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
    try {
      ctx.use('models').complete = async () => JSON.stringify(empty);
      const id = await core.root(),
        requests = [randomUUID(), randomUUID(), randomUUID()];
      for (const [i, requestId] of requests.entries()) {
        await core.conversations.submit({
          schemaVersion: 1,
          conversationId: id,
          requestId,
          message: `Synthetic request ${i}.`,
        });
        await settled(core, id);
        now += 21600000;
      }
      const refs = requests.map(requestId => ({ conversationId: id, requestId }));
      const self = ctx.use('self'),
        memory = ctx.use('memory'),
        pulse = ctx.use('pulse');
      const first = self.expect(
          {
            about: 'world',
            claim: 'Retained expectation',
            confidence: 1,
            settleBy: new Date(now + 86400000).toISOString(),
          },
          refs[0]!,
          now,
        ),
        second = self.expect(
          {
            about: 'world',
            claim: 'Retracted expectation',
            confidence: 1,
            settleBy: new Date(now + 86400000).toISOString(),
          },
          refs[1]!,
          now,
        );
      const turns = await ctx.use('conversations').evidenceTurns(id);
      const stances = requests
        .slice(0, 2)
        .flatMap(
          (requestId, i) =>
            self.proposeStance(
              {
                op: 'assert',
                topic: `Topic ${i}`,
                position: `Position ${i}`,
                evidence: [{ requestId, role: 'owner', text: `Synthetic request ${i}.` }],
              },
              { conversationId: id, turns, now, basis: [i ? 'b' : 'a'] },
            ).ops,
        );
      const ops = [
        first,
        second,
        ...stances,
        self.proposeOwnerState({ energy: 1, load: 0, mode: 'delivering', note: '' }, refs[1]!, now),
        ...ctx
          .use('emotion')
          .appraise(
            {
              turn: refs[2]!,
              from: ctx.use('emotion').moodAt(now),
              novelty: 1,
              agency: 1,
              relational: 0,
              drives: { competence: 1, coherence: 0, connection: 0, autonomy: 0 },
              felt: 'Synthetic',
            },
            now,
          ),
        ctx
          .use('emotion')
          .concern({ id: 'kept', status: 'open', summary: 'Retained concern', turn: refs[0]! }, now),
        ctx
          .use('emotion')
          .concern({ id: 'withdrawn', status: 'open', summary: 'Withdrawn concern', turn: refs[1]! }, now),
      ];
      for (const [i, nodeId] of ['a', 'b'].entries())
        ops.push(
          memoryOp('nodes', nodeRow(nodeId, { created_at: 1000 + i * 21600000, salience: 1 })),
          memoryOp('evidence', {
            node_id: nodeId,
            conversation_id: id,
            request_id: requests[i]!,
            role: 'owner',
            quote: `Synthetic request ${i}.`,
            start: 0,
            end: 20,
          }),
        );
      assert.deepEqual(
        (
          await pulse.commit({
            origin: 'turn',
            kind: 'introspect',
            turn: refs[2]!,
            summary: 'One merged batch across rewind cut',
            ops,
          })
        ).rejected,
        [],
      );
      const reflection = memory.reflect(
        {
          op: 'add',
          kind: 'belief',
          title: 'Shared reflection',
          content: 'Shared synthetic pattern',
          whenToRecall: 'Synthetic requests',
          confidence: 1,
          episodes: ['a', 'b'],
        },
        ['a', 'b'],
        now,
      );
      assert.deepEqual(reflection.rejected, []);
      await pulse.commit({
        origin: 'sleep',
        kind: 'sleep_consolidate',
        summary: 'Reflection of both sides',
        ops: reflection.ops,
      });
      const reflectionId = String(
        (reflection.ops.find(op => op.op === 'nodes' && op.before === null)!.after as { id: string }).id,
      );
      const mood = { ...emotion.prepare('SELECT * FROM mood').get() };
      const preview = await core.rewind.preview({ conversationId: id, requestId: requests[1]! }),
        operationId = randomUUID();
      const input = {
        operationId,
        conversationId: id,
        requestId: requests[1]!,
        previewToken: preview.previewToken,
        mode: 'conversation_only' as const,
        eraseMind,
      };
      const result = await core.rewind.apply(input);
      assert.deepEqual({ ...emotion.prepare('SELECT * FROM mood').get() }, mood);
      assert.ok(memory.nodes(['a']).length);
      assert.ok(selfDb.prepare('SELECT * FROM expectations WHERE id=?').get(JSON.parse(first.id)[0]));
      if (eraseMind) {
        assert.equal(memory.nodes(['b', reflectionId]).length, 0);
        assert.equal(
          selfDb.prepare('SELECT * FROM expectations WHERE id=?').get(JSON.parse(second.id)[0]),
          undefined,
        );
        assert.equal(selfDb.prepare('SELECT count(*) AS n FROM stance_events').get()!.n, 1);
        const encoded = memory.propose(
          {
            op: 'add',
            kind: 'concept',
            source: 'told',
            confidence: 1,
            title: 'Must not return',
            content: 'Synthetic request 1.',
            whenToRecall: 'Synthetic',
            evidence: [{ requestId: requests[1]!, role: 'owner', text: 'Synthetic request 1.' }],
          },
          { conversationId: id, turns, now, scope: null, valence: 0, arousal: 0, salience: 0 },
        );
        assert.equal(encoded.rejected[0]!.reason, 'forgotten_evidence');
      } else {
        assert.equal(memory.nodes(['b'])[0]!.rewound, true);
        assert.equal(memory.nodes(['b'])[0]!.salience, 0.5);
        assert.equal(memory.nodes([reflectionId])[0]!.confidence, 0.6 * 0.7);
        assert.equal(
          emotion.prepare("SELECT status FROM concerns WHERE id='withdrawn'").get()!.status,
          'dormant',
        );
        assert.equal(
          selfDb
            .prepare('SELECT reason FROM expectation_voids WHERE expectation_id=?')
            .get(JSON.parse(second.id)[0])!.reason,
          'rewound',
        );
        assert.equal(selfDb.prepare('SELECT count(*) AS n FROM rewound_stance_events').get()!.n, 1);
      }
      assert.equal(self.ownerState(now), null);
      const original = await ctx.use('conversations').evidenceTurns(id),
        fork = await ctx.use('conversations').evidenceTurns(result.forkedConversationId);
      assert.deepEqual(
        fork.find(turn => turn.requestId === requests[0])?.owner,
        original.find(turn => turn.requestId === requests[0])?.owner,
      );
      assert.equal(
        journal
          .prepare('SELECT count(*) AS n FROM watermarks WHERE conversation_id=?')
          .get(result.forkedConversationId)!.n,
        1,
      );
      const count = journal.prepare('SELECT count(*) AS n FROM changesets').get()!.n;
      await core.rewind.apply(input);
      assert.equal(journal.prepare('SELECT count(*) AS n FROM changesets').get()!.n, count);
      now += 30000;
      await pulse.drainDue();
      assert.equal(memory.nodes(['b']).length, eraseMind ? 0 : 1);
      assert.equal(
        selfDb
          .prepare('SELECT count(*) AS n FROM expectations WHERE conversation_id=?')
          .get(result.forkedConversationId)!.n,
        0,
      );
    } finally {
      await core.close();
      selfDb.close();
      emotion.close();
      journal.close();
      await model.close();
      await rm(root, { recursive: true, force: true });
    }
  });

test('SIGKILL after mind effects but before rewind journal acknowledgement does not lose or repeat after', async () => {
  const { spawn } = await import('node:child_process');
  const root = await mkdtemp(join(tmpdir(), 'wivyn-rewind-after-crash-'));
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ['--import', 'tsx', '--conditions=development', 'apps/core/src/testing/rewind-mind-crash.ts', root],
        { stdio: ['ignore', 'ignore', 'pipe'] },
      );
      let errors = '';
      child.stderr.on('data', data => {
        errors += data;
      });
      child.on('error', reject);
      child.on('exit', (code, signal) =>
        signal === 'SIGKILL' ? resolve() : reject(new Error(`${code}: ${errors}`)),
      );
    });
    const core = await openCore(root, { env: {}, now: () => 1000 });
    try {
      assert.equal((await core.conversations.list({})).conversations.length, 2);
      const db = new DatabaseSync(join(root, 'data/modules/memory/memory.sqlite')),
        journal = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
      assert.equal(
        db.prepare("SELECT confidence FROM nodes WHERE id='retracted-fact'").get()!.confidence,
        0.7,
      );
      assert.equal(
        journal.prepare("SELECT count(*) AS n FROM rewind_steps WHERE step='participants'").get()!.n,
        1,
      );
      db.close();
      journal.close();
    } finally {
      await core.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
