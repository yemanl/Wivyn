// Sample content for the Pergola specimen. Every transcript item and conversation is parsed by its
// Accord schema, so the specimen shows only what Heartwood can actually send. Shapes Accord does not
// carry yet (project directory, branch, models, context usage) are marked as drafts.
import { ConversationMetadataSchema, TranscriptItemSchema, type TranscriptItem } from '@wivyn/accord';
import type { Ask } from '../src/vines/ask/ask';
import type { Model } from '../src/composer/ComposerTools';

const requestId = '10000000-0000-4000-8000-000000000001';
let seq = 0;
const item = (raw: Record<string, unknown>) => TranscriptItemSchema.parse({ seq: seq++, requestId, live: false, ...raw });
export type ToolSample = Extract<TranscriptItem, { type: 'tool' }>;
const tool = (raw: Partial<ToolSample> & Pick<ToolSample, 'name' | 'arguments' | 'contentType'>) => item({
  type: 'tool', callId: `call_${seq}`, status: 'done', output: '', truncated: false, details: null, ...raw,
}) as ToolSample;

export const ownerText = '帮我看一下 notes 这个仓库里摘要脚本为什么把空行也算进字数，修好以后跑一下测试。';

export const markdownText = `问题出在 \`countWords\`：它按换行切分后没有过滤空串，所以每个空行都算了一个字。

我做了两处改动：

1. 切分后先 \`trim\`，再丢掉空串；
2. 给空行和全角空格各补了一条测试。

\`\`\`ts
export function countWords(text: string) {
  return text.split(/\\s+/u).map(part => part.trim()).filter(Boolean).length;
}
\`\`\`

| 情况 | 修改前 | 修改后 |
| --- | --- | --- |
| 三段文字，中间两个空行 | 5 | 3 |
| 只有全角空格 | 1 | 0 |

> 全角空格 \`U+3000\` 也属于 \`\\s\`，所以不需要单独处理。

测试已经全部通过，详见上面的 [运行记录](https://example.invalid/run)。还有一个小问题：\`summary.ts\` 里有一段**没有用到的**导入，要不要一起删掉？`;

export const markdownShowcase = `## 二级标题

正文里有 **加粗**、*斜体*、~~删除线~~、\`行内代码\` 和一个[链接](https://example.invalid)。

- 无序列表
  - 第二层
- [x] 已完成的任务
- [ ] 还没做的任务

文件路径可以点击，在编辑器里打开：\`src/markdown/Markdown.tsx:12\`、\`~/.wivyn/SOUL.md\`，或者写成链接 [highlighter.ts](src/markdown/highlighter.ts)。普通的 \`npm run build\` 仍是代码。

| 步骤 | 文件 | 结果 |
| --- | --- | --- |
| 切分 | \`src/summary.ts\` | 通过 |
| 截断 | — | 待定 |

\`\`\`bash
pnpm --filter @wivyn/pergola test
\`\`\`

\`\`\`python
def summary(notes: list[str]) -> str:
    """把每条笔记的第一句连起来。"""
    return "。".join(note.split("。")[0] for note in notes if note)
\`\`\`

\`\`\`
没有标注语言的代码块保持纯文本。
\`\`\`

\`\`\`mermaid
flowchart LR
  A[Pergola] -->|Accord IPC| B[Heartwood]
  B --> C[(Rings SQLite)]
\`\`\`

原文里的 <section>HTML</section> 会被清理成安全的内容。`;

export const streamingText = `我先读了 \`src/summary.ts\`，摘要的逻辑分成三步：

1. 按段落切分；
2. 每段取第一句；
3. 拼起来以后截到 200 字。

第二步在遇到只有标点的段落时会返回空串，所以`;

export const reasoningText = '用户说空行被算进了字数。先看 countWords 的实现：split(/\\n/) 之后直接取 length，空行会变成空串，确实会被计数。\n要确认测试里有没有覆盖这种情况，再看看全角空格。';

/** The task list of the `work` turn, as Wivyn last wrote it. */
export const todos = [
  { content: '读懂 countWords 现在怎么数字数', status: 'completed' as const },
  { content: '让空行不再计数', status: 'completed' as const },
  { content: '跑全部测试', status: 'in_progress' as const },
  { content: '更新摘要长度的说明', status: 'pending' as const },
];

/** A plan as `plan_ready` hands it in. */
export const plan = {
  plan: '字数统计把空行也算进去了，问题在 `src/words.ts` 的 `countWords`。\n\n- 跳过只有空白的行，其余逻辑不动。\n- 在 `words.test.ts` 补两个用例：连续空行、行尾空格。\n\n不碰 CLI 的输出格式。',
  steps: ['读 src/words.ts 里的 countWords', '跳过只有空白的行', '补连续空行和行尾空格的测试', '跑 pnpm test'],
};

export const tools = {
  todo: tool({ name: 'todo_write', contentType: 'json', arguments: { todos } }),
  plan: tool({ name: 'plan_ready', callId: 'call_plan', contentType: 'text', arguments: plan, output: 'The plan is with the owner. They will start it or ask for changes.' }),
  readDone: tool({
    name: 'read', contentType: 'file', arguments: { path: 'src/words.ts', offset: 1, limit: 12 },
    output: "// 统计一段笔记的字数，用于摘要的长度控制。\nexport function countWords(text: string) {\n  return text.split(/\\n/).length;\n}\n\nexport const LIMIT = 200;",
  }),
  readRunning: tool({ name: 'read', contentType: 'file', status: 'running', arguments: { path: 'src/summary.ts' } }),
  readError: tool({ name: 'read', contentType: 'file', status: 'error', arguments: { path: 'src/missing.ts' }, output: 'ENOENT: no such file or directory, open \'src/missing.ts\'' }),
  edit: tool({
    name: 'edit', contentType: 'diff', arguments: { path: 'src/words.ts', edits: [{ oldText: 'split(/\\n/).length', newText: 'split(/\\s+/u)…' }] },
    output: 'Successfully replaced 1 block(s) in src/words.ts.',
    details: {
      diff: [
        ' 1 // 统计一段笔记的字数，用于摘要的长度控制。',
        ' 2 export function countWords(text: string) {',
        '-3   return text.split(/\\n/).length;',
        '+3   return text.split(/\\s+/u).map(part => part.trim()).filter(Boolean).length;',
        ' 4 }',
        '   ...',
      ].join('\n'),
      firstChangedLine: 3,
    },
  }),
  editError: tool({ name: 'edit', contentType: 'text', status: 'error', arguments: { path: 'src/words.ts', edits: [{ oldText: 'length;', newText: 'size;' }] }, output: 'Could not find the exact text in src/words.ts. The old text must match exactly.' }),
  bashRunning: tool({
    name: 'bash', contentType: 'terminal', status: 'running', arguments: { command: 'pnpm test -- words' },
    output: '> notes@1.0.0 test\n> node --test src/*.test.ts\n\n▶ countWords\n  ✔ 普通文字 (0.4ms)\n  ✔ 空行不计数 (0.1ms)',
  }),
  bashDone: tool({
    name: 'bash', contentType: 'terminal', arguments: { command: 'pnpm test -- words' }, details: { exitCode: 0 },
    output: '▶ countWords\n  ✔ 普通文字 (0.4ms)\n  ✔ 空行不计数 (0.1ms)\n  ✔ 全角空格 (0.1ms)\n✔ countWords (1.2ms)\nℹ tests 3\nℹ pass 3\nℹ fail 0',
  }),
  bashError: tool({
    name: 'bash', contentType: 'terminal', status: 'error', arguments: { command: 'pnpm typecheck' }, details: { exitCode: 2 },
    output: "src/summary.ts(14,7): error TS2322: Type 'number' is not assignable to type 'string'.",
  }),
  bashTruncated: tool({
    name: 'bash', contentType: 'terminal', arguments: { command: 'git log --oneline' }, details: { exitCode: 0 }, truncated: true,
    output: Array.from({ length: 24 }, (_, index) => `${(0xa1b2c3d + index * 7919).toString(16).slice(0, 7)} 第 ${24 - index} 次提交：整理阅读笔记`).join('\n'),
  }),
  pending: tool({ name: 'bash', contentType: 'terminal', status: 'pending', arguments: { command: 'git status --short' } }),
  text: tool({ name: 'web_search', contentType: 'text', arguments: { query: 'Node.js \\s 全角空格', limit: 3 }, output: '1. MDN：\\s 匹配包括 U+3000 在内的 Unicode 空白字符。\n2. ECMAScript 规范 22.2.2.9：WhiteSpace 与 LineTerminator。\n3. Stack Overflow：JavaScript 正则与全角空格。' }),
  json: tool({ name: 'web_search', contentType: 'json', arguments: { query: '摘要 字数' }, output: JSON.stringify({ results: [{ id: 'm_12', text: '摘要控制在 200 字以内', score: 0.82 }, { id: 'm_31', text: '笔记仓库在 ~/notes', score: 0.64 }] }) }),
  jsonError: tool({ name: 'calendar_list', contentType: 'json', status: 'error', arguments: { from: '2026-10-24', to: '2026-10-31' }, output: JSON.stringify({ error: 'calendar_unavailable', message: '日历 Vine 没有连接' }) }),
};

/** The dev server a `processes` turn starts in the background, as its calls report it. */
export const devServer = { id: 'p-5e1f0c2a', command: 'pnpm dev', cwd: '/Users/preview/notes', status: 'running' as const, exitCode: null, signal: null, startedAt: new Date(Date.now() - 95_000).toISOString(), endedAt: null };
const DEV_READY = '> notes@0.3.0 dev /Users/preview/notes\n> vite --port 5173\n\n  VITE v6.3.5  ready in 412 ms\n\n  ➜  Local:   http://localhost:5173/\n\n[p-5e1f0c2a is running: pnpm dev]';
export const processTools = {
  start: tool({ name: 'process_start', contentType: 'terminal', arguments: { command: 'pnpm dev' }, details: devServer, output: DEV_READY }),
  read: tool({ name: 'process_output', contentType: 'terminal', arguments: { id: devServer.id }, details: devServer,
    output: '10:42:07 [vite] page reload src/summary.ts\n10:42:07 [vite] hmr update /src/words.ts\n\n[p-5e1f0c2a is running: pnpm dev]' }),
};

export const reasoning = {
  live: item({ type: 'reasoning', live: true, text: reasoningText }),
  done: item({ type: 'reasoning', text: reasoningText }),
};
export const errorItem = item({ type: 'error', code: 'provider_failed' });
export const partialItem = item({ type: 'partial', text: '我先读了 `src/summary.ts`，摘要的逻辑分成三步：按段落切分、每段取第一句、拼起来以后' });

const at = (minutesAgo: number) => new Date(Date.parse('2026-10-23T20:00:00Z') - minutesAgo * 60_000).toISOString();
const conversation = (n: number, title: string, minutesAgo: number, cwd: string | null) => ({
  ...ConversationMetadataSchema.parse({ conversationId: `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`, title, createdAt: at(minutesAgo + 60), updatedAt: at(minutesAgo), archived: false, project: cwd ? { cwd, branch: null } : null }),
});
export const conversations = [
  conversation(1, '摘要脚本把空行算进字数', 2, '/Users/owner/notes'),
  conversation(2, '本周阅读清单', 40, null),
  conversation(3, '给标签页加拖动排序', 95, '/Users/owner/Developer/wivyn'),
  conversation(4, '整理 10 月的照片', 300, null),
  conversation(5, '导出笔记为 EPUB', 1440, '/Users/owner/notes'),
  conversation(6, 'Electron 升级到 40', 2880, '/Users/owner/Developer/wivyn'),
  conversation(7, '周末去哪里走走', 4000, null),
];
export const header = { title: '摘要脚本把空行算进字数', cwd: '/Users/owner/notes', branch: 'fix/word-count' };

// Draft: the model list and context usage are not in Accord yet (WIVYN-39).
export const models: Model[] = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', provider: 'Anthropic' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', provider: 'Anthropic' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', provider: 'Anthropic' },
  { id: 'local-qwen', label: 'Qwen 3 32B', provider: '本机 Ollama' },
];

const ask = (value: Ask) => value;
export const asks: Record<string, Ask> = {
  choice: ask({
    question: '要不要顺手删掉 summary.ts 里没用到的导入？',
    detail: '第 3 行的 formatDate 没有被用到，删掉不影响行为。',
    options: [{ label: '删掉', description: '和这次修复放在同一个提交里' }, { label: '先不动', description: '只修字数统计' }],
    allowText: true, status: 'open', answer: null,
  }),
  text: ask({ question: '摘要的长度上限要改成多少？', detail: '现在是 200 字。', options: [], allowText: true, status: 'open', answer: null }),
  answered: ask({ question: '要不要顺手删掉 summary.ts 里没用到的导入？', detail: null, options: [], allowText: true, status: 'answered', answer: '删掉' }),
  cancelled: ask({ question: '要不要顺手删掉 summary.ts 里没用到的导入？', detail: null, options: [], allowText: true, status: 'cancelled', answer: null }),
};

