import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { SquareIcon } from 'lucide-react';
import type { Process } from '@wivyn/accord';
import { RowAction } from '@/components/row-action';
import { Button } from '@/components/ui/button';
import { homePath } from '@/lib/path';
import { cn } from '@/lib/utils';
import type { VinePanelProps } from '../types';
import { durationOf, firstLine, pick, standingOf, type Standing } from './processes';
import { useFocus, useProcessList, useProcessOutput } from './use-processes';
import { processesClient } from './client';

const dots: Record<Standing['tone'], string> = {
  running: 'bg-success animate-pulse motion-reduce:animate-none', done: 'bg-subtle-foreground', failed: 'bg-destructive', stopped: 'bg-disabled-foreground',
};
/** How close to the bottom counts as following the output. */
const FOLLOW_PX = 24;

function Empty({ children }: { children: React.ReactNode }) {
  return <div className="grid flex-1 place-items-center px-8 text-center text-sm text-subtle-foreground">{children}</div>;
}

/**
 * 终端: the background processes Wivyn started in this conversation, a subagent's included, and the output of the one
 * chosen, following its end as it grows. The owner reads them and can stop one; nothing is typed into them.
 */
export function TerminalPanel({ conversationId, writable }: VinePanelProps) {
  const [read, reload] = useProcessList(conversationId);
  const wanted = useFocus(state => state.wanted);
  const [chosen, setChosen] = useState<string | null>(wanted?.id ?? null);
  const [stopping, setStopping] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => { if (wanted) setChosen(wanted.id); }, [wanted]);

  async function stop(id: string) {
    setStopping(id);
    setFailed(false);
    try { await processesClient.kill({ conversationId, id }); } catch { setFailed(true); } finally { setStopping(null); reload(); }
  }

  const list = read.status === 'ready' ? read.value.processes : [];
  const running = list.filter(item => item.status === 'running').length;
  const header = (
    <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line-soft px-4">
      <h2 className="text-sm font-medium text-foreground">终端</h2>
      {running > 0 && <span className="text-xs text-subtle-foreground tabular-nums">{running} 个在运行</span>}
    </div>
  );

  if (read.status === 'loading') return <>{header}<Empty>正在读取后台进程…</Empty></>;
  if (read.status === 'failed') return <>{header}<Empty><span>读不到后台进程。<Button variant="link" size="xs" onClick={reload}>重试</Button></span></Empty></>;
  if (!list.length) return <>{header}<Empty>Wivyn 在这个对话里放到后台运行的命令会出现在这里，比如开发服务器、监听任务或耗时的测试。</Empty></>;

  const shown = pick(list, chosen);
  return (
    <>
      {header}
      <ul aria-label="后台进程" className="max-h-[38%] shrink-0 overflow-y-auto px-2.5 py-2">
        {list.map(item => (
          <ProcessRow key={item.id} process={item} selected={item.id === shown?.id} onSelect={() => setChosen(item.id)}
            stop={item.status === 'running' ? { busy: stopping === item.id, disabled: !writable || stopping !== null, run: () => void stop(item.id) } : null} />
        ))}
      </ul>
      {failed && <p role="alert" className="mx-4 mb-2 text-xs text-destructive">没能停止这个进程，它可能已经结束了。</p>}
      {shown && <ProcessOutputView key={shown.id} conversationId={conversationId} process={shown} />}
    </>
  );
}

function ProcessRow({ process, selected, onSelect, stop }: {
  process: Process; selected: boolean; onSelect: () => void; stop: { busy: boolean; disabled: boolean; run: () => void } | null;
}) {
  const standing = standingOf(process);
  return (
    <li className="group/row">
      <div className={cn('flex h-9 items-center gap-1 rounded-lg pr-1.5', selected ? 'bg-well' : 'hover:bg-well focus-within:bg-well')}>
        <button type="button" aria-current={selected || undefined} onClick={onSelect}
          className="flex h-full min-w-0 flex-1 items-center gap-2.5 rounded-lg pl-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <span className={cn('size-2 shrink-0 rounded-full', dots[standing.tone])} aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground" title={process.command}>{firstLine(process.command)}</span>
          <span className={cn('shrink-0 text-xs tabular-nums', standing.tone === 'failed' ? 'text-destructive' : 'text-subtle-foreground')}>
            {standing.label} · {durationOf(process, Date.now())}
          </span>
        </button>
        {stop && <RowAction label={stop.busy ? '正在停止' : '停止'} target={firstLine(process.command)} disabled={stop.disabled} onClick={stop.run}><SquareIcon aria-hidden="true" /></RowAction>}
      </div>
    </li>
  );
}

/** The chosen process's output. It follows the end while the owner is there, and holds still once they scroll up. */
function ProcessOutputView({ conversationId, process }: { conversationId: string; process: Process }) {
  const shown = useProcessOutput(conversationId, process.id);
  const scroller = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && following.current) element.scrollTop = element.scrollHeight;
  }, [shown?.text]);

  return (
    <section aria-label="输出" className="flex min-h-0 flex-1 flex-col border-t border-line-soft">
      <p className="flex h-9 shrink-0 items-center gap-3 px-4 text-xs text-subtle-foreground">
        <span className="min-w-0 truncate font-mono"><span className="select-none">$ </span>{firstLine(process.command)}</span>
        <span className="ml-auto shrink-0 truncate" title={process.cwd}>{homePath(process.cwd)}</span>
      </p>
      <div ref={scroller} onScroll={event => {
        const element = event.currentTarget;
        following.current = element.scrollHeight - element.scrollTop - element.clientHeight < FOLLOW_PX;
      }} className="min-h-0 flex-1 overflow-y-auto bg-well px-4 py-3">
        {shown?.earlier && <p className="pb-2 text-xs text-subtle-foreground">更早的输出没有保留。</p>}
        {!shown ? <p className="text-xs text-subtle-foreground">正在读取输出…</p>
          : shown.text ? <pre className="font-mono text-xs leading-5 whitespace-pre-wrap break-all text-muted-foreground select-text">{shown.text}</pre>
            : <p className="text-xs text-subtle-foreground">还没有输出。</p>}
      </div>
    </section>
  );
}
