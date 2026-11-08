import { PROCESS_TOOLS, ProcessSchema, type Process, type ProcessOutput } from '@wivyn/accord';
import type { ToolDescription, ToolItem } from '@/trace/describe';

/** The Terminal panel's id, which a tool row opens. */
export const TERMINAL_PANEL = 'terminal';

export type Standing = { label: string; tone: 'running' | 'done' | 'failed' | 'stopped' };

/** How a process stands, in a word or two. */
export function standingOf({ status, exitCode, signal }: Pick<Process, 'status' | 'exitCode' | 'signal'>): Standing {
  if (status === 'running') return { label: '运行中', tone: 'running' };
  if (status === 'killed') return { label: '已停止', tone: 'stopped' };
  if (exitCode === 0) return { label: '已结束', tone: 'done' };
  return { label: exitCode === null ? `被 ${signal ?? '信号'} 结束` : `退出码 ${exitCode}`, tone: 'failed' };
}

/** The first line of a command, which names it in a list. */
export const firstLine = (command: string) => command.split('\n')[0] ?? '';

/** How long a process has run, or ran: 12 秒, 3 分钟, 2 小时 5 分钟. */
export function durationOf({ startedAt, endedAt }: Pick<Process, 'startedAt' | 'endedAt'>, now: number) {
  const seconds = Math.max(0, Math.floor(((endedAt ? Date.parse(endedAt) : now) - Date.parse(startedAt)) / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes} 分钟` : `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`;
}

/** The characters of one process's output the panel keeps, its latest. */
export const SHOWN_MAX = 200_000;
/** The output the panel shows; `earlier` says older output is not among it. */
export type Shown = { text: string; earlier: boolean };

/** `shown` with a read appended, a gap marked where the read skipped output, kept to its latest `max` characters. */
export function appendRead(shown: Shown | null, read: Pick<ProcessOutput, 'text' | 'skipped'>, max = SHOWN_MAX): Shown {
  const gap = shown && read.skipped ? `\n… 省略了 ${read.skipped} 个字符 …\n` : '';
  const text = (shown?.text ?? '') + gap + read.text;
  const over = text.length - max;
  return { text: over > 0 ? text.slice(over) : text, earlier: over > 0 || (shown ? shown.earlier : read.skipped > 0) };
}

/** The process to show: the one chosen while it is listed, else the newest running, else the newest. */
export const pick = (processes: readonly Process[], chosen: string | null) =>
  processes.find(item => item.id === chosen) ?? processes.find(item => item.status === 'running') ?? processes[0] ?? null;

/** The process a call reports in its details once it is done. */
export function processOf(item: ToolItem): Process | null {
  const parsed = ProcessSchema.safeParse(item.details);
  return parsed.success ? parsed.data : null;
}

const argument = (item: ToolItem, key: string) => {
  const args = item.arguments;
  return args && typeof args === 'object' && !Array.isArray(args) ? args[key] : undefined;
};

const titles: Record<string, Record<ToolItem['status'], string>> = {
  [PROCESS_TOOLS.start]: { pending: '准备在后台运行', running: '正在后台启动', done: '已在后台运行', error: '后台运行失败' },
  [PROCESS_TOOLS.output]: { pending: '准备读取后台输出', running: '正在读取后台输出', done: '已读取后台输出', error: '读取后台输出失败' },
  [PROCESS_TOOLS.kill]: { pending: '准备停止后台进程', running: '正在停止后台进程', done: '已停止后台进程', error: '停止后台进程失败' },
};

/** The command a call is about: its process's once the call is done, else its own argument. */
export function commandOf(item: ToolItem) {
  const command = processOf(item)?.command ?? argument(item, 'command');
  return typeof command === 'string' ? command : null;
}

/** A process tool's call in the trace: what it did, the command it is about, and how the process stood after. */
export function describeProcessCall(item: ToolItem): ToolDescription {
  const process = processOf(item);
  const waiting = item.name === PROCESS_TOOLS.output && item.status === 'running' && Number(argument(item, 'wait')) > 0;
  const id = argument(item, 'id');
  return {
    title: waiting ? '正在等后台进程结束' : titles[item.name]?.[item.status] ?? item.name,
    description: firstLine(commandOf(item) ?? (typeof id === 'string' ? id : '')),
    mono: true,
    meta: process ? standingOf(process).label : null,
  };
}
