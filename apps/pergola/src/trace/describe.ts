import type { ToolContentType, TranscriptItem } from '@wivyn/accord';

export type ToolItem = Extract<TranscriptItem, { type: 'tool' }>;
type Status = ToolItem['status'];
type Json = ToolItem['arguments'];

const field = (value: Json | null, key: string) =>
  value && typeof value === 'object' && !Array.isArray(value) ? value[key] : undefined;
const text = (value: Json | null, key: string) => { const found = field(value, key); return typeof found === 'string' ? found : null; };
const count = (value: Json | null, key: string) => { const found = field(value, key); return typeof found === 'number' ? found : null; };

// Verbs by content kind, never by tool name, so a new Vine's tool reads correctly with no UI change.
const verbs: Record<ToolContentType, Record<Status, string>> = {
  terminal: { pending: '准备运行', running: '正在运行', done: '已运行', error: '运行失败' },
  diff: { pending: '准备修改', running: '正在修改', done: '已修改', error: '修改失败' },
  file: { pending: '准备读取', running: '正在读取', done: '已读取', error: '读取失败' },
  search: { pending: '准备搜索', running: '正在搜索', done: '已搜索', error: '搜索失败' },
  text: { pending: '准备调用', running: '正在调用', done: '已调用', error: '调用失败' },
  json: { pending: '准备调用', running: '正在调用', done: '已调用', error: '调用失败' },
};

/** One line of `details.diff`, as Pi Durable's edit writes it: sign, padded line number, text; `...` for skipped lines. */
export type DiffLine = { kind: 'add' | 'remove' | 'context' | 'gap'; line: number | null; text: string };

export function diffLines(diff: string): DiffLine[] {
  return diff.split('\n').filter(Boolean).map(raw => {
    const match = /^([+\- ])\s*(\d+) (.*)$/.exec(raw) ?? /^([+\- ])\s*(\d+)$/.exec(raw);
    if (!match) return { kind: 'gap', line: null, text: raw.trim() };
    const kind = match[1] === '+' ? 'add' : match[1] === '-' ? 'remove' : 'context';
    return { kind, line: Number(match[2]), text: match[3] ?? '' };
  });
}

/** How a tool call reads as a row: its tense-correct title, its quiet description and a short trailing fact. */
export type ToolDescription = { title: string; description: string; mono: boolean; meta: string | null };

/** The row of a call by its content kind. */
export function describeTool(item: ToolItem): ToolDescription {
  const verb = verbs[item.contentType][item.status];
  const path = text(item.arguments, 'path');
  const diff = text(item.details, 'diff');
  const exitCode = count(item.details, 'exitCode');
  switch (item.contentType) {
    case 'terminal':
      return { title: verb, description: (text(item.arguments, 'command') ?? '').split('\n')[0] ?? '', mono: true,
        meta: exitCode !== null && item.status !== 'running' ? `退出码 ${exitCode}` : null };
    case 'diff': {
      const lines = diff ? diffLines(diff) : [];
      const added = lines.filter(line => line.kind === 'add').length;
      const removed = lines.filter(line => line.kind === 'remove').length;
      return { title: verb, description: path ?? item.name, mono: true, meta: lines.length ? `+${added} −${removed}` : null };
    }
    case 'file': {
      const offset = count(item.arguments, 'offset') ?? 1;
      const shown = item.output ? item.output.split('\n').length : 0;
      return { title: verb, description: path ?? item.name, mono: true, meta: shown ? `第 ${offset}–${offset + shown - 1} 行` : null };
    }
    case 'search': {
      const found = count(item.details, 'matches');
      return { title: verb, description: text(item.arguments, 'pattern') ?? item.name, mono: true, meta: found === null ? null : found ? `${found} 处` : '没有结果' };
    }
    default:
      return { title: `${verb} ${item.name}`, description: summary(item.arguments), mono: false, meta: null };
  }
}

/** A one-line glance at a call's arguments: the first few string or number values. */
function summary(value: Json) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '';
  return Object.values(value).filter(inner => typeof inner === 'string' || typeof inner === 'number').slice(0, 3).join(' · ');
}

export const exitCodeOf = (item: ToolItem) => count(item.details, 'exitCode');
export const diffOf = (item: ToolItem) => text(item.details, 'diff');
export const commandOf = (item: ToolItem) => text(item.arguments, 'command');
export const pathOf = (item: ToolItem) => text(item.arguments, 'path');
export const offsetOf = (item: ToolItem) => count(item.arguments, 'offset');
