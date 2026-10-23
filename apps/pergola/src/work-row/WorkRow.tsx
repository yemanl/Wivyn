import type { LucideIcon } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

type Props = {
  icon: LucideIcon;
  iconTone?: string | undefined;
  /** Null while the title is still being read. */
  title: string | null;
  line: ReactNode;
  meta?: ReactNode;
  unread?: boolean;
  /** Quiet controls on the right; shown on hover, on focus and while the row is open. */
  actions?: ReactNode;
  /** A control that is always shown, e.g. a switch; it never opens the row. */
  control?: ReactNode;
  open: boolean;
  /** Scroll the row into view if it mounts open, e.g. after a jump from another tab. */
  reveal?: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
};

/** The one list row of work surfaces: two lines that open in place to show the detail. */
export function WorkRow({ icon: Icon, iconTone, title, line, meta, unread = false, actions, control, open, reveal = false, onOpenChange, children }: Props) {
  const row = useRef<HTMLLIElement>(null);
  // Only on mount: a row the owner opens by hand is already where they are looking.
  useEffect(() => { if (reveal && open) row.current?.scrollIntoView({ block: 'nearest' }); }, []);
  return (
    <Collapsible open={open} onOpenChange={onOpenChange} asChild>
      <li ref={row} className={cn('group/row rounded-lg transition-colors', open ? 'bg-muted' : 'hover:bg-accent/60')}>
        <div className="relative flex items-center gap-3 px-3 py-2.5">
          <Icon className={cn('size-4 shrink-0 text-subtle-foreground', iconTone)} aria-hidden="true" />
          <CollapsibleTrigger className="min-w-0 flex-1 text-left outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring/50">
            {title === null
              ? <Skeleton className="my-1 h-3.5 w-48" />
              : <span className={cn('block truncate text-sm', unread ? 'font-medium text-foreground' : 'text-muted-foreground')}>{title}</span>}
            <span className="block truncate text-xs text-subtle-foreground">{line}</span>
          </CollapsibleTrigger>
          {actions && (
            <div className={cn('relative flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover/row:opacity-100 focus-within:opacity-100', open && 'opacity-100')}>
              {actions}
            </div>
          )}
          {meta && <span className="relative shrink-0 text-xs text-subtle-foreground tabular-nums">{meta}</span>}
          {control && <div className="relative flex shrink-0 items-center gap-2">{control}</div>}
          <span className={cn('size-1.5 shrink-0 rounded-full', unread ? 'bg-primary' : 'bg-transparent')} aria-label={unread ? '未读' : undefined} />
        </div>
        <CollapsibleContent className="px-3 pb-4 pl-10">{children}</CollapsibleContent>
      </li>
    </Collapsible>
  );
}

/** A labelled group of rows, e.g. 需要你 / 今天 / 更早. */
export function RowGroup({ label, count, children }: { label: string; count?: number | undefined; children: ReactNode }) {
  return (
    <section aria-label={label} className="flex flex-col gap-0.5">
      <h2 className="flex items-baseline gap-2 px-3 pt-5 pb-1 text-xs font-medium text-subtle-foreground">
        {label}{count !== undefined && <span className="font-normal tabular-nums text-disabled-foreground">{count}</span>}
      </h2>
      <ul className="flex flex-col gap-0.5">{children}</ul>
    </section>
  );
}
