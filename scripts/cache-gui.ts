/**
 * The prompt cache baseline (WIVYN-121, docs/EVALS.md): one fixed conversation of twelve turns with tool calls, run in
 * the installed Wivyn Nightly with the model the owner configured there:
 *
 *   pnpm eval:cache [--timeout 5] [--keep]
 *
 * After each turn it opens the composer's context panel and reads what the turn's last model request reported: the
 * context, the tokens read back from the provider's cache and the tokens newly written to it. The panel rounds them to
 * three figures (`45.2k`), which is enough for a share. It measures the one protocol the default model speaks.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { repository } from './eval-tasks.js';
import { appVersion, openNightly, running, showProjects } from './nightly.js';

/** The project the conversation works in: small enough to read whole, with one bug and one script to run. */
const FILES: Record<string, string> = {
  'README.md': '# fruit-ledger\n\nAdds up what the fruit in `data/items.csv` costs.\n\n    node src/check.js\n',
  'data/items.csv': 'name,count,price\napple,4,0.5\n\nbanana,6,0.25\ncherry,20,0.1\n',
  'src/inventory.js': [
    "import { readFileSync } from 'node:fs';",
    '',
    'export function items(path) {',
    "  const [, ...rows] = readFileSync(path, 'utf8').split('\\n');",
    '  return rows.map(row => {',
    "    const [name, count, price] = row.split(',');",
    '    return { name, count: Number(count), price: Number(price) };',
    '  });',
    '}',
    '',
    'export function total(list) {',
    '  return list.reduce((sum, item) => sum + item.count * item.price, 0);',
    '}',
    '',
  ].join('\n'),
  'src/check.js': [
    "import { items, total } from './inventory.js';",
    '',
    "const list = items(new URL('../data/items.csv', import.meta.url).pathname);",
    "console.log('total', total(list));",
    '',
  ].join('\n'),
};

const TURNS = [
  '读一下 README.md，用一句话告诉我这个项目是做什么的。',
  '列出项目里所有的文件。',
  '跑一下 `node src/check.js`，告诉我输出了什么。',
  '输出对吗？看看 src/inventory.js，找出问题在哪。',
  '修好它，空行不该算进去。',
  '再跑一次 check，确认结果对了。',
  '在 data/items.csv 里加一行：pear，3 个，每个 1.5。',
  '再跑一次 check。',
  '给 total 函数上面加一行注释，说明金额是怎么算的。',
  '把 check.js 的输出改成每种水果一行「名称: 金额」，最后一行是合计。',
  '跑一下看看新的输出。',
  '总结一下这次我们改了哪些文件，各改了什么。',
];

type Reading = { turn: number; status: string; seconds: number; context: number | null; cacheRead: number; cacheWrite: number; share: number | null };

const { values } = parseArgs({ options: { timeout: { type: 'string', default: '5' }, keep: { type: 'boolean', default: false } } });
const timeoutMs = Number(values.timeout) * 60_000;
if (!(timeoutMs > 0)) throw new Error('--timeout must be a positive number of minutes');
if (await running()) throw new Error('Quit Wivyn Nightly first.');

const scratch = await realpath(await mkdtemp(join(tmpdir(), 'wivyn-cache-')));
const project = join(scratch, 'fruit-ledger');
for (const [path, content] of Object.entries(FILES)) {
  await mkdir(join(project, path, '..'), { recursive: true });
  await writeFile(join(project, path), content);
}
const output = join(repository, '.evals', `cache-${new Date().toISOString().replace(/[:.]/g, '-')}`);
await mkdir(output, { recursive: true });
await showProjects([project], true);

const readings: Reading[] = [];
let app: Awaited<ReturnType<typeof openNightly>> | undefined;
try {
  app = await openNightly();
  await app.newConversation(project);
  for (const [index, message] of TURNS.entries()) {
    const started = Date.now();
    const status = await app.turn(message, timeoutMs) ?? 'timeout';
    const seconds = (Date.now() - started) / 1000;
    const reading = { turn: index + 1, status, seconds, ...await panel(app) };
    readings.push(reading);
    console.log(`${String(reading.turn).padStart(2)} ${status.padEnd(9)} context ${String(reading.context).padStart(7)}  read ${String(reading.cacheRead).padStart(7)}  written ${String(reading.cacheWrite).padStart(6)}  ${reading.share === null ? '–' : `${(reading.share * 100).toFixed(1)}%`}`);
  }
  const shares = readings.flatMap(reading => reading.share === null ? [] : [reading.share]);
  // The first turn has nothing to read back yet, so the steady state is the mean from the second on.
  const later = readings.slice(1).flatMap(reading => reading.share === null ? [] : [reading.share]);
  const mean = (list: number[]) => list.length ? list.reduce((sum, value) => sum + value, 0) / list.length : null;
  const summary = { app: await appVersion(), model: app.model, machine: hostname(), turns: readings.length, mean: mean(shares), meanFromSecond: mean(later), readings };
  await writeFile(join(output, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(`\nmean read share ${summary.mean === null ? '–' : `${(summary.mean * 100).toFixed(1)}%`} · from turn 2 ${summary.meanFromSecond === null ? '–' : `${(summary.meanFromSecond * 100).toFixed(1)}%`} · ${app.model}\n${output}`);
} finally {
  await app?.quit().catch(error => console.error(`Nightly did not quit: ${error}`));
  if (!await running()) await showProjects([project], false);
  if (!values.keep) await rm(scratch, { recursive: true, force: true });
}

/** What the context panel says about the last request: `45.2k / 1M` and `缓存读回 40k · 新写入 1.2k`. */
async function panel(nightly: NonNullable<typeof app>) {
  await nightly.click(/\(上下文\)/);
  const { value: tree } = await nightly.wait(state => /\d[\d.]*[kM]? \/ \d/.test(state.tree_markdown ?? '') && state.tree_markdown, 'the context panel');
  await nightly.key('escape');
  await pause(300);
  const tokens = (text: string | undefined) => text === undefined ? 0 : Number.parseFloat(text) * (text.endsWith('M') ? 1_000_000 : text.endsWith('k') ? 1_000 : 1);
  const used = /(\d[\d.]*[kM]?) \/ \d[\d.]*[kM]?/.exec(tree)?.[1];
  const cache = /缓存读回 (\d[\d.]*[kM]?)(?: · 新写入 (\d[\d.]*[kM]?))?/.exec(tree);
  const context = used === undefined ? null : tokens(used);
  const cacheRead = tokens(cache?.[1]);
  return { context, cacheRead, cacheWrite: tokens(cache?.[2]), share: context ? cacheRead / context : null };
}
