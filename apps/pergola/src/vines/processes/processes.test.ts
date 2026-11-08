import assert from 'node:assert/strict';
import test from 'node:test';
import type { Process } from '@wivyn/accord';
import type { ToolItem } from '@/trace/describe';
import { appendRead, describeProcessCall, durationOf, pick, standingOf } from './processes';

const START = '2026-11-08T10:00:00.000Z';
const process = (fields: Partial<Process>): Process => ({
  id: 'p-1a2b3c4d', command: 'pnpm dev\n# watch', cwd: '/Users/preview/notes', status: 'running', exitCode: null, signal: null, startedAt: START, endedAt: null, ...fields,
});
const call = (fields: Partial<ToolItem>) => ({ name: 'process_output', status: 'done', arguments: {}, details: null, output: '', ...fields }) as ToolItem;

test('a process reads as running, ended, failed or stopped, with how long it ran', () => {
  assert.deepEqual(standingOf(process({})), { label: '运行中', tone: 'running' });
  assert.deepEqual(standingOf(process({ status: 'exited', exitCode: 0 })), { label: '已结束', tone: 'done' });
  assert.deepEqual(standingOf(process({ status: 'exited', exitCode: 1 })), { label: '退出码 1', tone: 'failed' });
  assert.deepEqual(standingOf(process({ status: 'exited', signal: 'SIGSEGV' })), { label: '被 SIGSEGV 结束', tone: 'failed' });
  assert.deepEqual(standingOf(process({ status: 'killed', signal: 'SIGTERM' })), { label: '已停止', tone: 'stopped' });
  const now = Date.parse(START);
  assert.equal(durationOf(process({}), now + 12_400), '12 秒');
  assert.equal(durationOf(process({}), now + 3 * 60_000), '3 分钟');
  assert.equal(durationOf(process({ endedAt: '2026-11-08T12:05:00.000Z' }), now + 86_400_000), '2 小时 5 分钟', 'an ended process keeps its run time');
});

test('the panel appends each read, marks what a read skipped and keeps only the latest output', () => {
  const first = appendRead(null, { text: 'ready\n', skipped: 12 });
  assert.deepEqual(first, { text: 'ready\n', earlier: true }, 'output before the first read is not shown');
  assert.deepEqual(appendRead(first, { text: 'GET /\n', skipped: 0 }), { text: 'ready\nGET /\n', earlier: true });
  assert.deepEqual(appendRead({ text: 'a\n', earlier: false }, { text: 'z\n', skipped: 900 }), { text: 'a\n\n… 省略了 900 个字符 …\nz\n', earlier: false });
  assert.deepEqual(appendRead({ text: 'abcdef', earlier: false }, { text: 'gh', skipped: 0 }, 5), { text: 'defgh', earlier: true });
});

test('the panel shows the chosen process, else the newest running one, else the newest', () => {
  const list = [process({ id: 'p-00000003', status: 'exited', exitCode: 0 }), process({ id: 'p-00000002' }), process({ id: 'p-00000001' })];
  assert.equal(pick(list, 'p-00000001')?.id, 'p-00000001');
  assert.equal(pick(list, 'p-ffffffff')?.id, 'p-00000002', 'a chosen process that is gone falls back');
  assert.equal(pick([list[0]!], null)?.id, 'p-00000003');
  assert.equal(pick([], null), null);
});

test('a process call reads as what it did to which command, and how the process stood after', () => {
  assert.deepEqual(describeProcessCall(call({ name: 'process_start', status: 'running', arguments: { command: 'pnpm dev\n# watch' } })),
    { title: '正在后台启动', description: 'pnpm dev', mono: true, meta: null });
  assert.deepEqual(describeProcessCall(call({ status: 'running', arguments: { id: 'p-1a2b3c4d', wait: 30 } })),
    { title: '正在等后台进程结束', description: 'p-1a2b3c4d', mono: true, meta: null }, 'until it is done, a read knows only the id');
  assert.deepEqual(describeProcessCall(call({ arguments: { id: 'p-1a2b3c4d' }, details: process({ status: 'exited', exitCode: 2 }) })),
    { title: '已读取后台输出', description: 'pnpm dev', mono: true, meta: '退出码 2' });
  assert.equal(describeProcessCall(call({ name: 'process_kill', details: process({ status: 'killed' }) })).meta, '已停止');
});
