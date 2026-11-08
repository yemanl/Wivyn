// Development-only stand-in for the preload bridge, so the UI can be designed in a plain browser.
// Never imported by src/ and never part of `vite build`. Every sample value is parsed by its contract.
import {
  AgentReadinessSchema, ConversationListSchema, ConversationMetadataSchema, ConversationPinsSchema, implement, VineError,
  activity, ask, conversations as conversationsContract, desktop, graft, hiraeth, mcp, models, pins as pinsContract, plan, processes, review, rewind, tendril, todo, trellis,
  type ConversationMetadata, type ConversationPins, type Implementation, type PlanState, type Process, type ReviewFile, type ReviewStatus, type VineEvent, type WivynBridge,
} from '@wivyn/accord';
import { toast } from 'sonner';
import { devServer, plan as samplePlan, todos } from './specimen-data';
import { transcriptPreview } from './transcript';

const params = new URLSearchParams(location.search);
const agent = AgentReadinessSchema.parse(params.get('agent') ?? 'ready');
const engineDown = params.get('engine') === 'down';

const sample = (title: string, minutesAgo: number, archived = false) => ConversationMetadataSchema.parse({
  conversationId: crypto.randomUUID(), title, archived,
  createdAt: new Date(Date.now() - minutesAgo * 60_000 - 3_600_000).toISOString(),
  updatedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
});
const conversations: ConversationMetadata[] = params.get('conversations') === '0' ? [] : [
  sample('整理本周的阅读笔记', 3),
  sample('给周报写一份摘要', 40),
  sample('比较两种本地向量索引', 180),
  sample('旧的旅行计划', 4000, true),
];
/** The preview's `vines.json`. */
const switchedOff = new Set(['title']);
let selected: string | null = conversations[0]?.conversationId ?? null;
let pins: ConversationPins = ConversationPinsSchema.parse({ revision: 1, conversationIds: conversations.slice(1, 2).map(item => item.conversationId) });
// ?pins=lose drops the reply of the next pin write after applying it, to exercise the retry path.
let loseNextPinReply = params.get('pins') === 'lose';
const pinReply = () => {
  if (loseNextPinReply) { loseNextPinReply = false; return Promise.reject(new VineError('runtime_unavailable')); }
  return Promise.resolve(pins);
};

const transcript = transcriptPreview(params, conversations);
const listeners = new Set<(event: VineEvent) => void>();
const emit = (event: VineEvent) => { for (const listener of listeners) listener(event); };
// ?transcript=plan: the selected conversation plans and has a plan to start.
const planning = new Map<string, Omit<PlanState, 'conversationId'>>(params.get('transcript') === 'plan' && selected ? [[selected, { on: true, ready: 'call_plan' }]] : []);
const REWOUND = [['/Users/preview/notes/src/words.ts', 'restore'], ['/Users/preview/notes/src/words.test.ts', 'restore'], ['/Users/preview/notes/src/blank.ts', 'delete']] as const;

/** The preview's review repository: one file staged, others changed; ?review=none has no project, ?push=reject is refused. */
const repo = { branch: 'main', upstream: 'origin/main' as string | null, ahead: 1, behind: 0, files: [
  { path: 'src/words.ts', from: null, staged: 'modified', unstaged: null },
  { path: 'src/words.test.ts', from: null, staged: null, unstaged: 'modified' },
  { path: 'src/legacy/count.ts', from: null, staged: null, unstaged: 'deleted' },
  { path: 'notes/plan.md', from: null, staged: null, unstaged: 'untracked' },
] as ReviewFile[] };
const repoStatus = (): ReviewStatus => params.get('review') === 'none' ? { kind: 'no_project' }
  : { kind: 'repository', root: '/Users/preview/notes', ...repo, files: repo.files.map(file => ({ ...file })), truncated: false };
const REVIEW_DIFFS: Record<string, string> = {
  'src/words.ts': ' 1 // 统计一段笔记的字数，用于摘要的长度控制。\n 2 export function countWords(text: string) {\n-3   return text.split(/\\n/).length;\n+3   return text.split(/\\s+/u).filter(Boolean).length;\n 4 }',
  'src/words.test.ts': '...\n 12 test(\'空行不计数\', () => {\n+13   assert.equal(countWords(\'a\\n\\n b\'), 2);\n+14   assert.equal(countWords(\'  \'), 0);\n 15 });',
  'src/legacy/count.ts': '-1 export const count = (text: string) => text.length;',
  'notes/plan.md': '+1 # 字数统计\n+2 \n+3 - 空行不计数\n+4 - 行尾空格不计数',
};
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** ?images=blind: the preview model does not see images. */
const seesImages = params.get('images') !== 'blind';
const PROJECT_FILES = ['README.md', 'package.json', 'src/words.ts', 'src/words.test.ts', 'src/summary.ts', 'src/legacy/count.ts', 'notes/plan.md', 'notes/reading-2026-11.md'];

/**
 * The preview's background processes, in the selected conversation: the dev server, writing a request line every
 * second while it runs, and a test run that failed. ?processes=none has none.
 */
const processList: Process[] = params.get('processes') === 'none' ? [] : [
  { ...devServer },
  { id: 'p-9b03d4e7', command: 'pnpm test -- --watch=false', cwd: '/Users/preview/notes', status: 'exited', exitCode: 1, signal: null, startedAt: new Date(Date.now() - 600_000).toISOString(), endedAt: new Date(Date.now() - 588_000).toISOString() },
];
const processOutput = new Map<string, string>([
  [devServer.id, '> notes@0.3.0 dev /Users/preview/notes\n> vite --port 5173\n\n  VITE v6.3.5  ready in 412 ms\n\n  ➜  Local:   http://localhost:5173/\n  ➜  Network: use --host to expose\n'],
  ['p-9b03d4e7', ' ✓ src/summary.test.ts (4 tests) 6ms\n ❯ src/words.test.ts (3 tests | 1 failed) 9ms\n   × countWords > skips blank lines\n     → expected 5 to be 3\n\n Test Files  1 failed | 1 passed (2)\n      Tests  1 failed | 6 passed (7)\n'],
]);
let served = 0;
setInterval(() => {
  const server = processList.find(item => item.id === devServer.id && item.status === 'running');
  if (!server || !selected) return;
  served += 1;
  const at = new Date().toTimeString().slice(0, 8);
  processOutput.set(server.id, `${processOutput.get(server.id)}${at} [vite] ${served % 4 ? `GET /summary 200 in ${8 + served % 7}ms` : 'hmr update /src/words.ts'}\n`);
  emit({ vine: 'processes', event: 'output', payload: { conversationId: selected, id: server.id } });
}, 1000);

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
const vines: Implementation[] = [
  implement(models, {
    async readiness() {
      if (engineDown) throw new VineError('runtime_unavailable');
      return agent;
    },
    async settings() { return { modelSource: 'none' as const, model: null }; },
    async save(input) { return { modelSource: 'file' as const, model: { providers: input.providers.map(({ apiKey: _, ...p }) => ({ ...p, configured: true })), defaultModel: input.defaultModel, compaction: input.compaction, configured: true } }; },
    async discover() { return []; },
    async test() { return null; },
    async composer({ conversationId }) { return { conversationId, models: [{ id: 'preview', label: 'preview', provider: 'preview' }], current: 'preview', currentProvider: 'preview', context: null, images: seesImages }; },
    async choose({ conversationId, modelId }) { return { conversationId, models: [{ id: modelId, label: modelId, provider: 'preview' }], current: modelId, currentProvider: 'preview', context: null, images: seesImages }; },
  }),
  // The selected conversation's project files to mention; a conversation without a project has none.
  implement(tendril, {
    async files({ conversationId, query }) {
      const root = conversations.find(item => item.conversationId === conversationId)?.project?.cwd ?? (conversationId === selected ? '/Users/preview/notes' : null);
      return { root, files: root ? PROJECT_FILES.filter(path => path.toLowerCase().includes(query.toLowerCase())) : [] };
    },
  }),
  implement(graft, {
    async list() {
      return [
        { name: 'example', description: '示例工作流程', path: '~/.wivyn/skills/example/SKILL.md' },
        { name: 'release-wivyn', description: '发布 Wivyn：验证、打 tag、推送。', origin: 'vesper', path: '~/.wivyn/skills/release-wivyn/SKILL.md' },
      ];
    },
    async read({ name }) { return { name, description: '示例工作流程', path: `~/.wivyn/skills/${name}/SKILL.md`, instructions: '按需读取说明，执行后检查结果。' }; },
  }),
  implement(hiraeth, {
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
  }),
  // ?transcript=work: Wivyn's task list for the selected conversation, pinned above its composer; ?transcript=plan: the plan's steps.
  implement(todo, { async read({ conversationId }) {
    const scenario = conversationId === selected ? params.get('transcript') : null;
    return { conversationId, todos: scenario === 'work' ? todos : scenario === 'plan' ? samplePlan.steps.map(content => ({ content, status: 'pending' as const })) : [] };
  } }),
  implement(plan, {
    async read({ conversationId }) { return { conversationId, ...planning.get(conversationId) ?? { on: false, ready: null } }; },
    async set({ conversationId, on }) {
      await new Promise(resolve => setTimeout(resolve, 300));
      planning.set(conversationId, { on, ready: null });
      emit({ vine: 'plan', event: 'changed', payload: { conversationId } });
      return { conversationId, on, ready: null };
    },
  }),
  implement(mcp, { async list() { return []; } }),
  implement(trellis, {
    async vines() {
      const none = { tools: [], sections: [], hooks: [], methods: [], requires: [], switchable: true };
      const state = (name: string) => ({ off: switchedOff.has(name), status: switchedOff.has(name) ? 'off' as const : 'loaded' as const });
      return [
        { name: 'pele', description: 'Mermaid 图表绘图指导与 diagram_check 语法预检', source: 'user' as const, ...none, ...state('pele'), tools: [{ name: 'diagram_check', effect: 'none' as const }], sections: ['pele'] },
        { name: 'web', description: '网页读取与搜索（web_fetch 开箱即用，web_search 读取 ~/.wivyn/web.json）', source: 'user' as const, ...none, ...state('web'), tools: [{ name: 'web_fetch', effect: 'none' as const }, { name: 'web_search', effect: 'none' as const }] },
        { name: 'notes', description: '', source: 'user' as const, ...none, off: false, status: 'failed' as const, error: '新版本没有加载成功，仍在运行上一版。', methods: [{ name: 'count', bare: true }] },
        { name: 'tendril', description: 'read、write、edit、bash', source: 'built-in' as const, ...none, off: false, status: 'loaded' as const, switchable: false, tools: [{ name: 'read', effect: 'none' as const }, { name: 'write', effect: 'files' as const }, { name: 'edit', effect: 'files' as const }, { name: 'bash', effect: 'unknown' as const }] },
        { name: 'mcp', description: '连接 MCP 服务器', source: 'built-in' as const, ...none, ...state('mcp') },
        { name: 'title', description: '用第一条消息给新对话命名', source: 'built-in' as const, ...none, ...state('title') },
      ];
    },
    async switch({ name, on }) {
      if (on) switchedOff.delete(name); else switchedOff.add(name);
      return null;
    },
  }),
  // The browser preview has no Main; a link names what would open.
  implement(desktop, {
    async chooseDirectory() { return '/Users/preview/project'; },
    async openLink({ target }) { toast.message(`将打开：${target}`); return null; },
  }),
  implement(review, {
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
  }),
  implement(processes, {
    async list({ conversationId }) { return { processes: conversationId === selected ? processList.map(item => ({ ...item })) : [] }; },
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
  }),
  // Going back to before any settled message: two files put back, one deleted, one that cannot be.
  implement(rewind, {
    async preview() {
      await new Promise(resolve => setTimeout(resolve, 300));
      return { turns: 2, files: REWOUND.map(([path, action]) => ({ path, action })), missed: ['/Users/preview/notes/assets/cover.png'], incomplete: true };
    },
    async rewind({ conversationId, files, conversation }) {
      await new Promise(resolve => setTimeout(resolve, 400));
      let forked: string | null = null;
      if (conversation) {
        const source = conversations.find(item => item.conversationId === conversationId);
        const now = new Date().toISOString();
        const entry = ConversationMetadataSchema.parse({ conversationId: crypto.randomUUID(), title: `${source?.title ?? '对话'}（回退）`, createdAt: now, updatedAt: now, archived: false });
        conversations.push(entry);
        forked = entry.conversationId;
      }
      return { restored: files ? REWOUND.map(([path]) => path) : [], failed: [], conversationId: forked };
    },
  }),
  implement(activity, transcript.activity),
  implement(ask, transcript.ask),
  implement(conversationsContract, {
    ...transcript.transcript,
    list: async () => ConversationListSchema.parse({ conversations: [...conversations], selectedConversationId: selected }),
    select: async ({ conversationId }) => { selected = conversationId; return null; },
    update: async input => {
      const index = conversations.findIndex(item => item.conversationId === input.conversationId);
      if (index < 0) throw new VineError('unknown_conversation');
      const entry = ConversationMetadataSchema.parse({ ...conversations[index]!, ...(input.action === 'archive' ? { archived: input.archived } : input.action === 'rename' ? { title: input.title } : { project: input.cwd ? { cwd: input.cwd, branch: null } : null }) });
      conversations[index] = entry;
      return entry;
    },
    create: async ({ conversationId }) => {
      const now = new Date().toISOString();
      const entry = ConversationMetadataSchema.parse({ conversationId, title: '新对话', createdAt: now, updatedAt: now, archived: false });
      conversations.push(entry);
      return entry;
    },
  }),
  implement(pinsContract, {
    read: async () => pins,
    set: async ({ conversationId, pinned }) => {
      const rest = pins.conversationIds.filter(id => id !== conversationId);
      pins = ConversationPinsSchema.parse({ ...pins, revision: pins.revision + 1, conversationIds: pinned ? [...rest, conversationId] : rest });
      return pinReply();
    },
    reorder: async ({ expectedRevision, conversationIds }) => {
      if (expectedRevision !== pins.revision) throw new VineError('pins_conflict');
      pins = ConversationPinsSchema.parse({ manualOrder: true, revision: pins.revision + 1, conversationIds });
      return pinReply();
    },
  }),
];

/** The same contracts as the desktop, answered in the page: inputs and outputs are validated exactly as Heartwood would. */
const bridge: WivynBridge = {
  async call(vine, method, input = {}) {
    const target = vines.find(item => item.name === vine);
    if (!target) throw new Error('unknown_vine');
    try { return await target.call(method, input); }
    catch (error) { throw new Error(error instanceof VineError ? error.code : 'vine_failed'); }
  },
  on: listener => { listeners.add(listener); return () => listeners.delete(listener); },
};
window.wivyn = bridge;
