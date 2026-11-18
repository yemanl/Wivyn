import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { gateway, openCore, streamed, toolCalls } from '../../../apps/core/src/testing/core.js';
import { personaHits } from '../../../apps/core/src/testing/persona.js';
import { ScriptedOwner, neutralAnswers } from '../owner.js';

test('scripted owner answers repeated asks within the same turn and retains the final response', async () => {
  assert.deepEqual(personaHits(neutralAnswers), []);
  const replies: string[] = [];
  let foreground = 0;
  const server = await gateway((body, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const last = body.messages.at(-1) as { role: string; content: string };
    if (last.role === 'tool') replies.push(last.content);
    const index = foreground++;
    response.end(index % 3 < 2 ? toolCalls({ id: `ask-${index}`, name: 'ask_owner', arguments: { question: 'Synthetic scheduling question?' } }) : streamed('Synthetic final response.'));
  });
  const root = await mkdtemp(join(tmpdir(), 'wivyn-owner-answers-'));
  const core = await openCore(root, { env: server.env(), off: ['title', 'pulse'] });
  try {
    const owner = new ScriptedOwner(core);
    await owner.run([
      { action: 'new', window: 'A' },
      { action: 'say', text: '合成排期问题。', answers: ['周三。'] },
      { action: 'say', text: 'Synthetic scheduling question.' },
    ]);
    assert.equal(owner.snapshots.length, 2);
    assert.equal(owner.followUps.length, 4);
    assert.deepEqual(owner.followUps.map(row => row.scripted), [true, false, false, false]);
    assert.ok(replies[0]!.includes('周三。'));
    assert.ok(replies[1]!.includes(neutralAnswers.zh));
    assert.ok(replies.slice(2).every(reply => reply.includes(neutralAnswers.en)));
    assert.ok(owner.snapshots.every(snapshot => snapshot.items.some(item => item.type === 'message' && item.role === 'wivyn' && item.text === 'Synthetic final response.')));
    assert.ok(owner.snapshots.every(snapshot => snapshot.turns.every(turn => turn.status === 'answered')));
  } finally { await core.close(); await server.close(); await rm(root, { recursive: true, force: true }); }
});

test('option-only asks require a matching scripted choice and report the unsupported wait', async () => {
  const server = await gateway((_body, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(toolCalls({ id: 'option-only', name: 'ask_owner', arguments: { question: 'Synthetic choice?', allowText: false, options: [{ label: 'A' }, { label: 'B' }] } }));
  });
  const root = await mkdtemp(join(tmpdir(), 'wivyn-owner-options-'));
  const core = await openCore(root, { env: server.env(), off: ['title', 'pulse'] });
  try {
    const owner = new ScriptedOwner(core);
    await assert.rejects(owner.run([{ action: 'new', window: 'A' }, { action: 'say', text: 'Synthetic option without a supplied choice.' }]), /foreground_wait_ask_requires_scripted_option/);
    assert.equal(owner.followUps.length, 1);
    assert.equal(owner.followUps[0]!.answered, false);
  } finally { await core.close(); await server.close(); await rm(root, { recursive: true, force: true }); }
});
