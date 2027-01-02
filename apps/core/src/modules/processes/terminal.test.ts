import assert from 'node:assert/strict';
import { test } from 'node:test';
import { until } from '../../testing/core.js';
import { HeadTail } from './output.js';
import { processTable, within } from './table.js';

test('head and tail are bounded across chunks and drain only once', () => {
  const view = new HeadTail(8);
  view.append('start');
  view.append('x'.repeat(1_000_000));
  view.append('end!');
  assert.equal(view.drain(), 'star\n[1000001 characters omitted]\nend!');
  assert.equal(view.drain(), '');
  view.append('next');
  assert.equal(view.drain(), 'next');
});

test('Ctrl+C reaches the active terminal job and leaves its shell reusable', async t => {
  const table = processTable({ changed() {}, output() {} });
  t.after(() => table.close());
  const shell = table.start('root', 'bash --noprofile --norc -i', process.cwd(), { tty: true });
  shell.write('echo rea""dy; sleep 60\n');
  await until(() => shell.output.read().text.includes('ready'), 'shell never started');
  shell.write('\u0003');
  await until(() => shell.output.read().text.includes('^C'), 'interrupt not echoed');
  shell.write('echo sta""tus=$?; exit\n');
  assert.ok(await within(shell.ended, 4000), shell.output.read().text);
  assert.match(shell.output.read().text, /status=130/);
});

test('terminal timeout allows the TERM handler to flush its final output', async t => {
  const table = processTable({ changed() {}, output() {} });
  t.after(() => table.close());
  const shell = table.start('root', "trap 'echo flushed; exit 0' TERM; while true; do sleep 5; done", process.cwd(), { tty: true, timeout: 1 });
  assert.ok(await within(shell.ended, 5000));
  assert.equal(shell.describe().status, 'killed');
  assert.match(shell.model.drain(), /flushed/);
});

test('child cleanup kills a separate interactive job group that ignores TERM and HUP', async t => {
  const table = processTable({ changed() {}, output() {} });
  t.after(() => table.close());
  const shell = table.start('root', 'bash --noprofile --norc -i', process.cwd(), { tty: true, childConversationId: 'worker' });
  shell.write("bash -c 'trap \"\" HUP TERM; echo worker=$$; exec sleep 60'\n");
  const pid = () => Number(/worker=(\d+)/.exec(shell.output.read().text)?.[1]);
  await until(() => pid() > 1, 'interactive job did not start');
  const worker = pid();
  function alive() {
    try { process.kill(worker, 0); return true; } catch { return false; }
  }
  t.after(() => { if (alive()) process.kill(worker, 'SIGKILL'); });
  await table.killForChild('worker');
  await until(() => !alive(), 'interactive job outlived its child agent');
  assert.equal(shell.describe().status, 'killed');
});
