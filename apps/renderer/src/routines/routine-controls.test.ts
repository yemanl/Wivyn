import assert from 'node:assert/strict';
import test from 'node:test';
import type { Routine } from '@wivyn/contracts';
import { createRoutineControls } from './routine-controls';

const routine = { routineId: '00000000-0000-4000-8000-000000000001', revision: 2 };

function setup(replies: ('ok' | 'lost')[]) {
  const seen: { control: string; requestId: string }[] = [];
  let n = 0;
  const reply = (control: string) => async (input: { requestId: string }) => {
    seen.push({ control, requestId: input.requestId });
    if (replies.shift() === 'lost') throw new Error('runtime_unavailable');
    return {} as Routine;
  };
  const run = createRoutineControls(() => ({ pause: reply('pause'), resume: reply('resume'), end: reply('end') }), () => `id-${++n}`);
  return { run, seen };
}

test('a control retried after a lost reply reuses its request id', async () => {
  const { run, seen } = setup(['lost', 'ok']);
  await assert.rejects(run('pause', routine));
  await run('pause', routine);
  assert.deepEqual(seen.map(s => s.requestId), ['id-1', 'id-1']);
});

test('a confirmed control, another control or another revision draws a new id', async () => {
  const { run, seen } = setup(['ok', 'lost', 'ok']);
  await run('pause', routine);
  await assert.rejects(run('end', routine));
  await run('end', { ...routine, revision: 3 });
  assert.deepEqual(seen.map(s => s.requestId), ['id-1', 'id-2', 'id-3']);
});
