import assert from 'node:assert/strict';
import test from 'node:test';
import { describeTool, diffLines, type ToolItem } from './describe';

const tool = (raw: Partial<ToolItem> & Pick<ToolItem, 'name' | 'contentType'>): ToolItem => ({
  seq: 0, type: 'tool', requestId: null, live: false, callId: 'call_1', arguments: {}, status: 'done', output: '', truncated: false, details: null, ...raw,
});

// The diff body reads Pi Durable's edit `details.diff` directly; a format drift would silently mis-colour lines.
test('Pi Durable edit diffs parse into signed, numbered lines and gaps', () => {
  const diff = [' 9 const a = 1;', '-10   return text.split(/\\n/).length;', '+10   return words.length;', '+11', '   ...'].join('\n');
  assert.deepEqual(diffLines(diff), [
    { kind: 'context', line: 9, text: 'const a = 1;' },
    { kind: 'remove', line: 10, text: '  return text.split(/\\n/).length;' },
    { kind: 'add', line: 10, text: '  return words.length;' },
    { kind: 'add', line: 11, text: '' },
    { kind: 'gap', line: null, text: '...' },
  ]);
  assert.equal(describeTool(tool({ name: 'edit', contentType: 'diff', arguments: { path: 'a.ts' }, details: { diff } })).meta, '+2 −1');
});

// A new Vine's tool must read correctly with no UI change: the row follows the content kind Heartwood chose.
test('an unknown tool reads by its content kind, in the right tense', () => {
  const running = describeTool(tool({ name: 'calendar_list', contentType: 'json', status: 'running', arguments: { from: '2026-10-24', limit: 5, all: true } }));
  assert.deepEqual(running, { title: '正在调用 calendar_list', description: '2026-10-24 · 5', mono: false, meta: null });
  assert.equal(describeTool(tool({ name: 'sh', contentType: 'terminal', arguments: { command: 'ls\npwd' }, details: { exitCode: 1 } })).description, 'ls');
  assert.equal(describeTool(tool({ name: 'cat', contentType: 'file', status: 'error', arguments: { path: 'x.md' } })).title, '读取失败');
});

test('a search reads as what it looked for and how much it found, whichever Vine searched', () => {
  assert.deepEqual(describeTool(tool({ name: 'grep', contentType: 'search', arguments: { pattern: 'countWords', glob: '*.ts' }, details: { matches: 12 } })),
    { title: '已搜索', description: 'countWords', mono: true, meta: '12 处' });
  assert.equal(describeTool(tool({ name: 'find', contentType: 'search', arguments: { pattern: '*.md' }, details: { matches: 0 } })).meta, '没有结果');
  assert.deepEqual(describeTool(tool({ name: 'find', contentType: 'search', status: 'running', arguments: { pattern: '*.md' } })).meta, null);
});
