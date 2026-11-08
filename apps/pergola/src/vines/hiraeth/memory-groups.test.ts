import assert from 'node:assert/strict';
import test from 'node:test';
import type { MemoryFile } from '@wivyn/accord';
import { memoryGroups, memoryLabel } from './memory-groups';

const file = (kind: MemoryFile['kind'], name: string, project: string | null = null): MemoryFile => ({ path: `/home/${name}`, kind, name, project, size: 0, modified: null });

test('memory files are grouped by kind in the page order, and a project is named by its directory', () => {
  const files = [file('user', 'USER.md'), file('memory', 'MEMORY.md'), file('project', 'site-0a1b2c3d', '/work/site'), file('project', 'old-11111111'), file('note', '2026-11-07'), file('note', '2026-11-06'), file('vesper', 'VESPER.md')];
  assert.deepEqual(memoryGroups(files).map(group => [group.title, group.files.map(memoryLabel)]), [
    ['关于你', ['USER.md']], ['长期记忆', ['MEMORY.md']], ['项目', ['site', 'old-11111111']], ['每日笔记', ['2026-11-07', '2026-11-06']], ['Vesper', ['VESPER.md']],
  ]);
  assert.deepEqual(memoryGroups([file('user', 'USER.md')]).map(group => group.title), ['关于你'], 'empty kinds are left out');
});
