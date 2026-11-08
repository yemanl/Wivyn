import { useState, type ReactNode } from 'react';
import { ChevronRightIcon, Undo2Icon } from 'lucide-react';
import type { ReviewFile } from '@wivyn/accord';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { vines } from '@/lib/bridge';
import { useBridgeRead } from '@/lib/use-bridge-read';
import { TraceDiff } from '@/trace/ToolTrace';
import { cn } from '@/lib/utils';
import { CHANGES, discardQuestion, splitPath } from './review';

const tones = { add: 'text-success', change: 'text-petal', remove: 'text-destructive', conflict: 'text-waiting' } as const;

/** One action of a row: an icon button with its name in a tooltip. */
export function RowAction({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label={label} disabled={disabled} onClick={onClick} className="text-subtle-foreground hover:text-foreground">{children}</Button>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  );
}

/** The file's diff, read again while it is open, so it follows the file as it changes. */
function FileDiff({ conversationId, path, staged }: { conversationId: string; path: string; staged: boolean }) {
  const [read] = useBridgeRead(() => vines.review.diff({ conversationId, path, staged }), { deps: [conversationId, path, staged], everyMs: 3000 });
  if (read.status === 'loading') return <p className="px-3 py-2 text-xs text-subtle-foreground">正在读取 diff…</p>;
  if (read.status === 'failed') return <p className="px-3 py-2 text-xs text-subtle-foreground">读不到这个文件的 diff。</p>;
  const { diff, binary, truncated } = read.value;
  if (binary) return <p className="px-3 py-2 text-xs text-subtle-foreground">二进制文件，没有文本 diff。</p>;
  if (!diff) return <p className="px-3 py-2 text-xs text-subtle-foreground">没有文本改动。</p>;
  return (
    <div className="px-1 pb-2">
      <TraceDiff path={path} diff={diff} />
      {truncated && <p className="px-2 pt-1 text-xs text-subtle-foreground">diff 太长，只显示了前面一部分。</p>}
    </div>
  );
}

/**
 * A changed file: its change as one letter, its name and folder, and its actions, shown on hover or focus. A click
 * opens its diff. Discarding asks first, in the row.
 */
export function FileRow({ conversationId, file, staged, actions, onDiscard, disabled }: {
  conversationId: string; file: ReviewFile; staged: boolean; actions: ReactNode; onDiscard?: (() => void) | undefined; disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const change = CHANGES[(staged ? file.staged : file.unstaged)!];
  const { name, folder } = splitPath(file.path);
  return (
    <li className="group/row">
      <div className="flex h-8 items-center gap-1 rounded-lg pr-1.5 hover:bg-well focus-within:bg-well">
        <button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}
          className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-lg pl-1.5 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <ChevronRightIcon className={cn('size-3.5 shrink-0 text-disabled-foreground transition-transform duration-120 motion-reduce:transition-none', open && 'rotate-90')} aria-hidden="true" />
          <span className={cn('w-3 shrink-0 text-center font-mono text-xs font-medium', tones[change.tone])} title={change.label}>{change.letter}</span>
          <span className="sr-only">{change.label}：</span>
          <span className="min-w-0 truncate text-foreground">{name}</span>
          {folder && <span className="min-w-0 shrink truncate text-xs text-subtle-foreground">{folder}</span>}
          {file.from && <span className="min-w-0 shrink truncate text-xs text-subtle-foreground">← {file.from}</span>}
        </button>
        <div className={cn('flex shrink-0 items-center opacity-0 transition-opacity duration-120 group-hover/row:opacity-100 group-focus-within/row:opacity-100 motion-reduce:transition-none', asking && 'hidden')}>
          {onDiscard && <RowAction label={file.unstaged === 'untracked' ? '删除' : '丢弃改动'} disabled={disabled} onClick={() => setAsking(true)}><Undo2Icon aria-hidden="true" /></RowAction>}
          {actions}
        </div>
      </div>
      {asking && onDiscard && (
        <div role="group" aria-label={discardQuestion(file)} className="mx-1.5 mb-1 flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive-soft px-2.5 py-1.5 text-xs">
          <span className="min-w-0 flex-1 text-foreground">{discardQuestion(file)}这一步撤不回来。</span>
          <Button size="xs" variant="ghost" onClick={() => setAsking(false)}>取消</Button>
          <Button size="xs" variant="destructive" disabled={disabled} onClick={() => { setAsking(false); onDiscard(); }}>{file.unstaged === 'untracked' ? '删除' : '丢弃'}</Button>
        </div>
      )}
      {open && <FileDiff conversationId={conversationId} path={file.path} staged={staged} />}
    </li>
  );
}
