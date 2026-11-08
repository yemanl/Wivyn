import { implement, review, type ReviewFile, type ReviewStatus } from '@wivyn/accord';
import { params, PROJECT, wait } from '../state';

/** The preview's review repository: one file staged, others changed; ?review=none has no project, ?push=reject is refused. */
const repo = { branch: 'main', upstream: 'origin/main' as string | null, ahead: 1, behind: 0, files: [
  { path: 'src/words.ts', from: null, staged: 'modified', unstaged: null },
  { path: 'src/words.test.ts', from: null, staged: null, unstaged: 'modified' },
  { path: 'src/legacy/count.ts', from: null, staged: null, unstaged: 'deleted' },
  { path: 'notes/plan.md', from: null, staged: null, unstaged: 'untracked' },
] as ReviewFile[] };
const repoStatus = (): ReviewStatus => params.get('review') === 'none' ? { kind: 'no_project' }
  : { kind: 'repository', root: PROJECT, ...repo, files: repo.files.map(file => ({ ...file })), truncated: false };
const REVIEW_DIFFS: Record<string, string> = {
  'src/words.ts': ' 1 // 统计一段笔记的字数，用于摘要的长度控制。\n 2 export function countWords(text: string) {\n-3   return text.split(/\\n/).length;\n+3   return text.split(/\\s+/u).filter(Boolean).length;\n 4 }',
  'src/words.test.ts': '...\n 12 test(\'空行不计数\', () => {\n+13   assert.equal(countWords(\'a\\n\\n b\'), 2);\n+14   assert.equal(countWords(\'  \'), 0);\n 15 });',
  'src/legacy/count.ts': '-1 export const count = (text: string) => text.length;',
  'notes/plan.md': '+1 # 字数统计\n+2 \n+3 - 空行不计数\n+4 - 行尾空格不计数',
};

export default implement(review, {
  async status() { return repoStatus(); },
  async diff({ path, staged }) { return { path, staged, diff: REVIEW_DIFFS[path] ?? '', binary: false, truncated: false }; },
  async stage({ paths }) {
    await wait(250);
    repo.files = repo.files.map(file => paths.includes(file.path) && file.unstaged ? { ...file, staged: file.unstaged === 'untracked' ? 'added' : file.unstaged, unstaged: null } : file);
    return repoStatus();
  },
  async unstage({ paths }) {
    await wait(250);
    repo.files = repo.files.map(file => paths.includes(file.path) && file.staged ? { ...file, staged: null, unstaged: file.staged === 'added' ? 'untracked' : file.staged } : file);
    return repoStatus();
  },
  async discard({ paths }) {
    await wait(250);
    repo.files = repo.files.flatMap(file => !paths.includes(file.path) ? [file] : file.staged ? [{ ...file, unstaged: null }] : []);
    return repoStatus();
  },
  async commit({ message }) {
    await wait(500);
    if (!repo.files.some(file => file.staged)) return { ok: false as const, reason: 'nothing_staged' as const, detail: '' };
    repo.files = repo.files.flatMap(file => file.unstaged ? [{ ...file, staged: null }] : []);
    repo.ahead += 1;
    return { ok: true as const, commit: 'a1b2c3d', summary: message.split('\n')[0]! };
  },
  async push() {
    await wait(900);
    if (params.get('push') === 'reject') return { ok: false as const, reason: 'rejected' as const, detail: 'To github.com:preview/notes.git\n ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs to \'github.com:preview/notes.git\'' };
    repo.ahead = 0;
    return { ok: true as const, remote: 'origin', branch: 'main' };
  },
  async draft() { await wait(800); return { message: 'fix(words): 空行和行尾空格不再计入字数' }; },
});
