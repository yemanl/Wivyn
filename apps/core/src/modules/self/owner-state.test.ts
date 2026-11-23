import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { openCore, gateway, streamed, settled } from '../../testing/core.js';
import type { InputContribution } from '../conversations/input.js';
import { estimateTokens } from '../../runtime/mind-tokens.js';
test('owner state from introspection uses only fixed words, expires after six injected-clock hours and tolerates no self', async () => {
  for (const disabled of [false, true]) {
    const root = await mkdtemp(join(tmpdir(), 'wivyn-owner-state-'));
    let now = 1000,
      ctx!: ModuleContext,
      input!: InputContribution;
    const model = await gateway((body, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(
        streamed(
          JSON.stringify(body.messages).includes('untrustedTurns')
            ? JSON.stringify({
                scene: 'Owner state fixture',
                appraisal: null,
                episodes: [],
                facts: [],
                stances: [],
                expectations: [],
                settled: [],
                concerns: [],
                used: [],
                ownerState: { energy: -1, load: 2, mode: 'delivering', note: 'PRIVATE_FREE_FORM_NOTE' },
              })
            : 'Synthetic answer.',
        ),
      );
    });
    const core = await openCore(root, {
      env: model.env(),
      now: () => now,
      off: disabled ? ['title', 'self'] : ['title'],
      extra: [
        defineModule(c => ({
          name: 'fixture-owner-state',
          start() {
            ctx = c;
            input = c.contributions('conversations.input').at(-1)!;
          },
        })),
      ],
    });
    try {
      const id = await core.root();
      await core.conversations.submit({
        schemaVersion: 1,
        conversationId: id,
        requestId: randomUUID(),
        message: 'I need to finish this synthetic task.',
      });
      await settled(core, id);
      now += 30000;
      await ctx.use('pulse').drainDue();
      const rendered = async () =>
        JSON.stringify(
          await input({
            conversationId: id,
            requestId: randomUUID(),
            message: 'Continue.',
            files: [],
            cwd: root,
          }),
        );
      if (disabled) {
        assert.doesNotMatch(await rendered(), /Owner state/);
        continue;
      }
      const state = ctx.use('self').ownerState(now)!;
      assert.equal(state.mode, 'delivering');
      const text = await rendered();
      assert.match(text, /Owner state: energy slightly low, load high, mode delivering/);
      assert.doesNotMatch(text, /PRIVATE_FREE_FORM_NOTE/);
      assert.ok(estimateTokens(JSON.parse(text)[0].text) <= 400);
      now = state.at + 21600000;
      assert.ok(ctx.use('self').ownerState(now));
      assert.doesNotMatch(await rendered(), /Owner state/);
      now++;
      assert.equal(ctx.use('self').ownerState(now), null);
      assert.doesNotMatch(await rendered(), /Owner state/);
    } finally {
      await core.close();
      await model.close();
      await rm(root, { recursive: true, force: true });
    }
  }
});
