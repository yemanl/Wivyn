import { hiraeth, implement, VineError } from '@wivyn/accord';
import { conversations } from '../state';

/** The preview's memory home: the curated files, one project, three daily notes and Vesper's log. */
const home = '/Users/preview/.wivyn';
const day = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);
const memory = new Map<string, string>([
  [`${home}/USER.md`, '# USER\n\n- 用中文交流，技术名词保留英文。\n- 喜欢先看结论，再看理由。\n- 每天早上先读 Linear 上的待办。\n'],
  [`${home}/MEMORY.md`, '# MEMORY\n\n- Wivyn 的检查命令：`pnpm typecheck && pnpm test && pnpm build`。\n- 桌面 E2E 只在 OrbStack 里跑：`pnpm e2e:isolated`。\n- 发布由 owner 自己做。\n'],
  [`${home}/projects/wivyn-3f2a91c0/MEMORY.md`, '# Wivyn\n\n- 一切皆插件：新能力写成 Vine，外壳不出现 Vine 的名字。\n- 提交信息写 `Fixes WIVYN-n`。\n'],
  [`${home}/memory/${day(0)}.md`, `# ${day(0)}\n\n- 记忆页面接上了预览。\n- Vesper 的 Skill 草稿在 Graft 里标出来源。\n`],
  [`${home}/memory/${day(1)}.md`, `# ${day(1)}\n\n- 第二次发布前都先跑 \`pnpm e2e:isolated\`。\n`],
  [`${home}/memory/${day(2)}.md`, `# ${day(2)}\n\n- 比较了两种本地向量索引，FTS5 已经够用。\n`],
  [`${home}/VESPER.md`, `# VESPER\n\n## ${day(1)} 08:12 · Daily review\n\n- MEMORY.md: added the E2E rule, seen on two days.\n- Drafted the Skill release-wivyn.\n`],
]);
const kindOf = (path: string) => path.endsWith('/USER.md') && !path.includes('/projects/') ? 'user' as const
  : path.endsWith('/VESPER.md') ? 'vesper' as const : path.includes('/projects/') ? 'project' as const
  : path.includes('/memory/') ? 'note' as const : 'memory' as const;
const memoryFile = (path: string) => {
  const kind = kindOf(path);
  const name = kind === 'project' ? path.split('/').at(-2)! : kind === 'note' ? path.split('/').at(-1)!.slice(0, -3) : path.split('/').at(-1)!;
  const text = memory.get(path);
  return { path, kind, name, project: kind === 'project' ? '/Users/preview/wivyn' : null, size: text?.length ?? 0, modified: text === undefined ? null : new Date().toISOString() };
};
const order = ['user', 'memory', 'project', 'note', 'vesper'];
const knownPath = (path: string) => { if (!memory.has(path) && !path.startsWith(`${home}/`)) throw new VineError('not_memory_file'); };

export default implement(hiraeth, {
  async files() {
    const paths = new Set([`${home}/USER.md`, `${home}/MEMORY.md`, `${home}/VESPER.md`, ...memory.keys()]);
    const files = [...paths].map(memoryFile).sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || b.name.localeCompare(a.name));
    return { files };
  },
  async read({ path }) { knownPath(path); return { path, text: memory.get(path) ?? '' }; },
  async write({ path, text }) { knownPath(path); memory.set(path, text); return null; },
  async remove({ path }) { knownPath(path); memory.delete(path); return null; },
  async search({ query }) {
    const lines = [...memory].flatMap(([path, text]) => text.split('\n').map((snippet, index) => ({ path, line: index + 1, snippet })));
    const sessions = conversations.filter(item => item.title.includes(query)).map(item => ({ conversationId: item.conversationId, title: item.title, project: null, role: 'owner' as const, at: item.updatedAt, snippet: item.title }));
    return { memory: lines.filter(hit => hit.snippet.includes(query)), sessions };
  },
});
