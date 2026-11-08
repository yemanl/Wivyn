import { FilePenLineIcon, FileTextIcon, SearchIcon, SquareTerminalIcon, WrenchIcon, type LucideIcon } from 'lucide-react';
import type { ToolContentType } from '@wivyn/accord';
import { CodeView } from '@/markdown/CodeView';
import { languageOfPath } from '@/markdown/highlighter';
import { cn } from '@/lib/utils';
import { toolView } from '@/vines/registry';
import { commandOf, describeTool, diffLines, diffOf, exitCodeOf, offsetOf, pathOf, type ToolDescription, type ToolItem } from './describe';
import { ShowAll, useClamp } from './clamp';
import { TraceRow, type IconMotion, type TraceTone } from './TraceRow';

export const toolIcons: Record<ToolContentType, { icon: LucideIcon; motion: IconMotion }> = {
  terminal: { icon: SquareTerminalIcon, motion: 'slide' }, diff: { icon: FilePenLineIcon, motion: 'wiggle' }, file: { icon: FileTextIcon, motion: 'lift' },
  search: { icon: SearchIcon, motion: 'search' },
  text: { icon: WrenchIcon, motion: 'wiggle' }, json: { icon: WrenchIcon, motion: 'wiggle' },
};

export const toolTone = (status: ToolItem['status']): TraceTone => status === 'running' ? 'live' : status === 'pending' ? 'waiting' : status === 'error' ? 'error' : 'done';

const well = 'overflow-hidden rounded-xl border border-line-soft bg-well';
const terminal = 'overflow-x-auto px-3 font-mono text-xs leading-5 whitespace-pre-wrap break-all';

/** How a call reads: in its Vine's words when its view keeps it a row, otherwise by its content kind. */
export const describeCall = (item: ToolItem): ToolDescription => toolView(item.name)?.row?.describe(item) ?? describeTool(item);

/** A tool call as one trace row; its words and body are its Vine's, or chosen by the content kind Heartwood picked. */
export function ToolTrace({ item, defaultOpen }: { item: ToolItem; defaultOpen?: boolean }) {
  const { title, description, mono, meta } = describeCall(item);
  const { icon, motion } = toolIcons[item.contentType];
  const Own = toolView(item.name)?.row?.Body;
  return (
    <TraceRow icon={icon} motion={motion} tone={toolTone(item.status)} note={item.status === 'error' ? reasonOf(item) : null} title={title} description={description} mono={mono} meta={meta} defaultOpen={defaultOpen}>
      {Own ? <Own item={item} /> : <Body item={item} />}
      {item.truncated && <p className="pt-1.5 text-xs text-subtle-foreground">输出太长，这里只保留了一部分。</p>}
    </TraceRow>
  );
}

/** The first line of a failed call's output, which is where tools put their error. */
const reasonOf = (item: ToolItem) => item.output.split('\n').map(line => line.trim()).find(Boolean) ?? null;

function Body({ item }: { item: ToolItem }) {
  switch (item.contentType) {
    case 'terminal': return <Terminal item={item} />;
    case 'diff': return <Diff item={item} />;
    case 'file': return <File item={item} />;
    case 'search': return <Found item={item} />;
    case 'json': return <Call item={item} json />;
    default: return <Call item={item} />;
  }
}

function Terminal({ item }: { item: ToolItem }) {
  const exitCode = exitCodeOf(item);
  const { shown, hidden, expand } = useClamp(item.output ? item.output.split('\n') : [], 'tail');
  const output = shown.length > 0 || item.status === 'running';
  return (
    <div className={well}>
      <pre className={cn(terminal, 'pt-2', !output && 'pb-2')}><span className="text-subtle-foreground select-none">$ </span>{commandOf(item)}</pre>
      <ShowAll hidden={hidden} onClick={expand} before />
      {output && (
        <pre className={cn(terminal, 'pb-2 text-muted-foreground')}>
          {shown.join('\n')}
          {item.status === 'running' && <span className="ml-0.5 inline-block h-3.5 w-1.5 translate-y-0.5 animate-pulse bg-petal motion-reduce:animate-none" aria-hidden="true" />}
        </pre>
      )}
      {item.status !== 'running' && item.status !== 'pending' && (
        <p className={cn('border-t border-line-soft px-3 py-1.5 text-xs', item.status === 'error' ? 'text-destructive' : 'text-success')}>
          {exitCode !== null ? `退出码 ${exitCode}` : item.status === 'error' ? '命令失败' : '已完成'}
        </p>
      )}
    </div>
  );
}

function Diff({ item }: { item: ToolItem }) {
  const diff = diffOf(item);
  if (!diff) return <Call item={item} />;
  return <TraceDiff path={pathOf(item)} diff={diff} />;
}

export function TraceDiff({ path, diff }: { path: string | null; diff: string }) {
  const { shown, hidden, expand } = useClamp(diffLines(diff));
  return (
    <div className={well}>
      <p className="border-b border-line-soft px-3 py-1.5 font-mono text-xs text-muted-foreground">{path}</p>
      <pre className="overflow-x-auto py-1 font-mono text-xs leading-5">
        <code className="grid min-w-max">
          {shown.map((line, index) => (
            <span key={index} className={cn('flex pr-3', line.kind === 'add' && 'bg-success/10', line.kind === 'remove' && 'bg-destructive-soft')}>
              <span className="w-12 shrink-0 select-none pr-2 text-right text-disabled-foreground tabular-nums">{line.line ?? ''}</span>
              <span className={cn('w-4 shrink-0 select-none', line.kind === 'add' ? 'text-success' : line.kind === 'remove' ? 'text-destructive' : 'text-disabled-foreground')}>
                {line.kind === 'add' ? '+' : line.kind === 'remove' ? '−' : line.kind === 'gap' ? '⋯' : ''}
              </span>
              <span className={cn(line.kind === 'gap' ? 'text-disabled-foreground' : 'text-foreground')}>{line.kind === 'gap' ? '' : line.text || ' '}</span>
            </span>
          ))}
        </code>
      </pre>
      <ShowAll hidden={hidden} onClick={expand} />
    </div>
  );
}

function File({ item }: { item: ToolItem }) {
  const path = pathOf(item);
  const { shown, hidden, expand } = useClamp(item.output.split('\n'));
  if (item.status === 'error') return <Call item={item} />;
  return (
    <div className={well}>
      <p className="border-b border-line-soft px-3 py-1.5 font-mono text-xs text-muted-foreground">{path}</p>
      <CodeView code={shown.join('\n')} language={path ? languageOfPath(path) : null} startLine={offsetOf(item) ?? 1} />
      <ShowAll hidden={hidden} onClick={expand} />
    </div>
  );
}

/** What a search found, one path or `path:line: text` per line. */
function Found({ item }: { item: ToolItem }) {
  const { shown, hidden, expand } = useClamp(item.output ? item.output.split('\n') : []);
  if (item.status === 'error' || shown.length === 0) return <Call item={item} />;
  return (
    <div className={well}>
      <pre className={cn(terminal, 'py-2 text-muted-foreground')}>{shown.join('\n')}</pre>
      <ShowAll hidden={hidden} onClick={expand} />
    </div>
  );
}

/** The fallback for any tool: its arguments and its output, as text or formatted JSON. */
function Call({ item, json = false }: { item: ToolItem; json?: boolean }) {
  let output = item.output;
  if (json) try { output = JSON.stringify(JSON.parse(item.output), null, 2); } catch { /* shown as sent */ }
  const args = useClamp(JSON.stringify(item.arguments, null, 2).split('\n'));
  const result = useClamp(output ? output.split('\n') : []);
  return (
    <div className={cn(well, 'divide-y divide-line-soft')}>
      <section aria-label="参数">
        <p className="px-3 pt-1.5 text-xs text-subtle-foreground">参数</p>
        <CodeView code={args.shown.join('\n')} language="json" />
        <ShowAll hidden={args.hidden} onClick={args.expand} />
      </section>
      {output && (
        <section aria-label="结果">
          <p className={cn('px-3 pt-1.5 text-xs', item.status === 'error' ? 'text-destructive' : 'text-subtle-foreground')}>{item.status === 'error' ? '错误' : '结果'}</p>
          {json
            ? <CodeView code={result.shown.join('\n')} language="json" />
            : <pre className="overflow-x-auto px-3 py-2 font-mono text-xs leading-5 whitespace-pre-wrap break-words text-foreground">{result.shown.join('\n')}</pre>}
          <ShowAll hidden={result.hidden} onClick={result.expand} />
        </section>
      )}
    </div>
  );
}
