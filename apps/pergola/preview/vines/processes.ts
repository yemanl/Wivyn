import { implement, processes, VineError, type Process } from '@wivyn/accord';
import { devServer } from '../specimen-data';
import { emit, params, PROJECT, selection, wait } from '../state';

/**
 * The preview's background processes, in the selected conversation: the dev server, writing a request line every
 * second while it runs, and a test run that failed. ?processes=none has none.
 */
const processList: Process[] = params.get('processes') === 'none' ? [] : [
  { ...devServer },
  { id: 'p-9b03d4e7', command: 'pnpm test -- --watch=false', cwd: PROJECT, status: 'exited', exitCode: 1, signal: null, startedAt: new Date(Date.now() - 600_000).toISOString(), endedAt: new Date(Date.now() - 588_000).toISOString() },
];
const processOutput = new Map<string, string>([
  [devServer.id, '> notes@0.3.0 dev /Users/preview/notes\n> vite --port 5173\n\n  VITE v6.3.5  ready in 412 ms\n\n  ➜  Local:   http://localhost:5173/\n  ➜  Network: use --host to expose\n'],
  ['p-9b03d4e7', ' ✓ src/summary.test.ts (4 tests) 6ms\n ❯ src/words.test.ts (3 tests | 1 failed) 9ms\n   × countWords > skips blank lines\n     → expected 5 to be 3\n\n Test Files  1 failed | 1 passed (2)\n      Tests  1 failed | 6 passed (7)\n'],
]);
let served = 0;
setInterval(() => {
  const server = processList.find(item => item.id === devServer.id && item.status === 'running');
  const selected = selection.current;
  if (!server || !selected) return;
  served += 1;
  const at = new Date().toTimeString().slice(0, 8);
  processOutput.set(server.id, `${processOutput.get(server.id)}${at} [vite] ${served % 4 ? `GET /summary 200 in ${8 + served % 7}ms` : 'hmr update /src/words.ts'}\n`);
  emit({ vine: 'processes', event: 'output', payload: { conversationId: selected, id: server.id } });
}, 1000);

export default implement(processes, {
  async list({ conversationId }) { return { processes: conversationId === selection.current ? processList.map(item => ({ ...item })) : [] }; },
  async output({ id, after }) {
    const text = processOutput.get(id);
    if (text === undefined) throw new VineError('unknown_process');
    const from = Math.min(after ?? 0, text.length);
    return { id, text: text.slice(from), skipped: 0, next: text.length };
  },
  async kill({ conversationId, id }) {
    await wait(400);
    const found = processList.find(item => item.id === id);
    if (!found) throw new VineError('unknown_process');
    Object.assign(found, { status: 'killed', signal: 'SIGTERM', endedAt: new Date().toISOString() });
    emit({ vine: 'processes', event: 'changed', payload: { conversationId } });
    return { ...found };
  },
});
