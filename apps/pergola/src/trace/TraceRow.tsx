import { ChevronRightIcon, LoaderCircleIcon, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { cn } from '@/lib/utils';

export type TraceTone = 'quiet' | 'waiting' | 'live' | 'error';

type Props = {
  icon: LucideIcon;
  tone: TraceTone;
  /** In the right tense: 正在运行 while live, 已运行 once done. */
  title: ReactNode;
  description?: string | undefined;
  mono?: boolean | undefined;
  meta?: string | null | undefined;
  defaultOpen?: boolean | undefined;
  /** Absent for a step with nothing to show; the row then does not open. */
  children?: ReactNode;
};

/**
 * One line for every step of Wivyn's work (AI Elements Trace): icon, title, quiet description and a
 * short trailing fact. The body opens in place under the row.
 */
export function TraceRow({ icon: Icon, tone, title, description, mono, meta, defaultOpen, children }: Props) {
  const head = (
    <>
      {tone === 'live'
        ? <LoaderCircleIcon className="size-3.5 shrink-0 animate-spin text-live motion-reduce:animate-none" aria-hidden="true" />
        : <Icon className={cn('size-3.5 shrink-0', tone === 'error' ? 'text-destructive' : tone === 'waiting' ? 'text-waiting' : 'text-subtle-foreground')} aria-hidden="true" />}
      <span className={cn('shrink-0', tone === 'error' ? 'text-destructive' : tone === 'waiting' ? 'text-waiting' : 'text-muted-foreground')}>{title}</span>
      {description && <span className={cn('min-w-0 truncate text-subtle-foreground', mono && 'font-mono text-xs')}>{description}</span>}
      <span className="ml-auto flex shrink-0 items-center gap-1.5 pl-2 text-xs text-subtle-foreground tabular-nums">
        {meta}
        {children !== undefined && <ChevronRightIcon className="size-3.5 transition-transform group-data-open/trace:rotate-90 motion-reduce:transition-none" aria-hidden="true" />}
      </span>
    </>
  );
  const row = 'flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm';
  if (children === undefined) return <div className={row}>{head}</div>;
  return (
    <Collapsible defaultOpen={defaultOpen} className="group/trace">
      <CollapsibleTrigger className={cn(row, 'outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring')}>{head}</CollapsibleTrigger>
      <CollapsibleContent className="pt-1 pb-2 pl-7">{children}</CollapsibleContent>
    </Collapsible>
  );
}
