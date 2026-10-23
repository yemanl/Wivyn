import { FilePenLineIcon, FileTextIcon, SquareTerminalIcon, WrenchIcon, type LucideIcon } from 'lucide-react';
import type { ToolContentType } from '@wivyn/accord';
import { CodeView } from '@/markdown/CodeView';
import { languageOfPath } from '@/markdown/highlighter';
import { cn } from '@/lib/utils';
import { commandOf, describeTool, diffLines, diffOf, exitCodeOf, offsetOf, pathOf, type ToolItem } from './describe';
import { TraceRow } from './TraceRow';

const icons: Record<ToolContentType, LucideIcon> = {
  terminal: SquareTerminalIcon, diff: FilePenLineIcon, file: FileTextIcon, text: WrenchIcon, json: WrenchIcon,
};

const well = 'overflow-hidden rounded-lg border border-border bg-muted';

/** A tool call as one trace row; its body is chosen by the content kind Heartwood picked. */
export function ToolTrace({ item, defaultOpen }: { item: ToolItem; defaultOpen?: boolean }) {
  const { title, description, mono, meta } = describeTool(item);
  const tone = item.status === 'running' ? 'live' : item.status === 'pending' ? 'waiting' : item.status === 'error' ? 'error' : 'quiet';
  return (
    <TraceRow icon={icons[item.contentType]} tone={tone} title={title} description={description} mono={mono} meta={meta} defaultOpen={defaultOpen}>
      <Body item={item} />
      {item.truncated && <p className="pt-1.5 text-xs text-subtle-foreground">输出太长，这里只保留了一部分。</p>}
    </TraceRow>
  );
}

function Body({ item }: { item: ToolItem }) {
  switch (item.contentType) {
    case 'terminal': return <Terminal item={item} />;
    case 'diff': return <Diff item={item} />;
    case 'file': return <File item={item} />;
    case 'json': return <Call item={item} json />;
    default: return <Call item={item} />;
  }
}

function Terminal({ item }: { item: ToolItem }) {
  const exitCode = exitCodeOf(item);
  return (
    <div className={well}>
      <pre className="max-h-72 overflow-auto px-3 py-2 font-mono text-xs leading-5 whitespace-pre-wrap break-all text-foreground">
        <span className="text-subtle-foreground select-none">$ </span>{commandOf(item)}
        {item.output && <>{'\n'}<span className="text-muted-foreground">{item.output}</span></>}
        {item.status === 'running' && <span className="ml-0.5 inline-block h-3.5 w-1.5 translate-y-0.5 animate-pulse bg-live motion-reduce:animate-none" aria-hidden="true" />}
      </pre>
      {item.status !== 'running' && item.status !== 'pending' && (
        <p className={cn('border-t border-border px-3 py-1.5 text-xs', item.status === 'error' ? 'text-destructive' : 'text-success')}>
          {exitCode !== null ? `退出码 ${exitCode}` : item.status === 'error' ? '命令失败' : '已完成'}
        </p>
      )}
    </div>
  );
}

function Diff({ item }: { item: ToolItem }) {
  const diff = diffOf(item);
  if (!diff) return <Call item={item} />;
  return (
    <div className={well}>
      <p className="border-b border-border px-3 py-1.5 font-mono text-xs text-muted-foreground">{pathOf(item)}</p>
      <pre className="max-h-96 overflow-auto py-1 font-mono text-xs leading-5">
        <code className="grid min-w-max">
          {diffLines(diff).map((line, index) => (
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
    </div>
  );
}

function File({ item }: { item: ToolItem }) {
  const path = pathOf(item);
  if (item.status === 'error') return <Call item={item} />;
  return (
    <div className={well}>
      <p className="border-b border-border px-3 py-1.5 font-mono text-xs text-muted-foreground">{path}</p>
      <CodeView className="max-h-80" code={item.output} language={path ? languageOfPath(path) : null} startLine={offsetOf(item) ?? 1} />
    </div>
  );
}

/** The fallback for any tool: its arguments and its output, as text or formatted JSON. */
function Call({ item, json = false }: { item: ToolItem; json?: boolean }) {
  let output = item.output;
  if (json) try { output = JSON.stringify(JSON.parse(item.output), null, 2); } catch { /* shown as sent */ }
  return (
    <div className={cn(well, 'divide-y divide-border')}>
      <section aria-label="参数">
        <p className="px-3 pt-1.5 text-xs text-subtle-foreground">参数</p>
        <CodeView code={JSON.stringify(item.arguments, null, 2)} language="json" />
      </section>
      {item.output && (
        <section aria-label="结果">
          <p className={cn('px-3 pt-1.5 text-xs', item.status === 'error' ? 'text-destructive' : 'text-subtle-foreground')}>{item.status === 'error' ? '错误' : '结果'}</p>
          {json
            ? <CodeView className="max-h-80" code={output} language="json" />
            : <pre className="max-h-80 overflow-auto px-3 py-2 font-mono text-xs leading-5 whitespace-pre-wrap break-words text-foreground">{output}</pre>}
        </section>
      )}
    </div>
  );
}
