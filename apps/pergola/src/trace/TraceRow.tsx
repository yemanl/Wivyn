import { CheckIcon, ChevronRightIcon, XIcon, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Bud } from '@/dango/Dango';
import { cn } from '@/lib/utils';

/** `done` earns a ✓ and `error` a ×: results are always said with a symbol, never only by the dango. */
export type TraceTone = 'quiet' | 'waiting' | 'live' | 'done' | 'error';
/** The icon's hover motion, in the manner of animate-ui; one per kind of step. */
export type IconMotion = 'lift' | 'search' | 'wiggle' | 'slide' | 'beat';

export const iconMotions: Record<IconMotion, string> = {
  lift: 'group-hover/row:animate-icon-lift', search: 'group-hover/row:animate-icon-search', wiggle: 'group-hover/row:animate-icon-wiggle',
  slide: 'group-hover/row:animate-icon-slide', beat: 'group-hover/row:animate-icon-beat',
};

/** Live words: a light passes through the text (prompt-kit Text shimmer), no glow. */
export function Shimmer({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span className={cn('animate-shimmer bg-[linear-gradient(90deg,var(--ink-2)_38%,var(--petal)_50%,var(--ink-2)_62%)] bg-size-[260%_100%] bg-clip-text text-transparent motion-reduce:animate-none motion-reduce:text-muted-foreground', className)}>
      {children}
    </span>
  );
}

type Props = {
  icon: LucideIcon;
  motion?: IconMotion | undefined;
  tone: TraceTone;
  /** In the right tense: 正在运行 while live, 已运行 once done. */
  title: ReactNode;
  /** What the step touched; `mono` shows it as a code chip (a path, a command). */
  description?: string | undefined;
  mono?: boolean | undefined;
  meta?: string | null | undefined;
  /** Why a step did not work: stays visible under the row, since × alone never explains. */
  note?: string | null | undefined;
  defaultOpen?: boolean | undefined;
  /** Absent for a step with nothing to show; the row then does not open. */
  children?: ReactNode;
};

/**
 * One line for every step of Wivyn's work (AI Elements Trace): icon, title, what it touched and a short
 * trailing fact, then the step's mark: a bud while it works, ✓ or × once it is done. The body opens in place.
 */
export function TraceRow({ icon: Icon, motion, tone, title, description, mono, meta, note, defaultOpen, children }: Props) {
  const head = (
    <>
      <Icon className={cn('size-[15px] shrink-0 motion-reduce:animate-none', tone === 'error' ? 'text-destructive' : tone === 'waiting' ? 'text-waiting' : 'text-muted-foreground', motion && iconMotions[motion])} aria-hidden="true" />
      <span className={cn('shrink-0', tone === 'error' ? 'text-destructive' : tone === 'waiting' ? 'text-waiting' : 'text-foreground')}>
        {tone === 'live' ? <Shimmer>{title}</Shimmer> : title}
      </span>
      {description && (mono
        ? <span className="min-w-0 truncate rounded-sm bg-tint px-1.5 py-0.5 font-mono text-[12.5px] leading-4 text-highlight-foreground">{description}</span>
        : <span className="min-w-0 truncate text-subtle-foreground">{description}</span>)}
      <span className="ml-auto flex shrink-0 items-center gap-2 pl-2 font-mono text-xs text-subtle-foreground tabular-nums">
        {meta && <span className="animate-rise">{meta}</span>}
        <Mark tone={tone} />
        {children !== undefined && <ChevronRightIcon className="size-3.5 transition-transform duration-240 ease-soft group-data-open/trace:rotate-90 motion-reduce:transition-none" aria-hidden="true" />}
      </span>
    </>
  );
  const row = 'group/row flex h-10 w-full min-w-0 items-center gap-2.5 rounded-xl px-2.5 text-left text-sm';
  const why = note && <p className="-mt-1 truncate pr-2.5 pb-1.5 pl-9 text-[13px] text-rose-ink">{note}</p>;
  if (children === undefined) return <div><div className={row}>{head}</div>{why}</div>;
  return (
    <Collapsible defaultOpen={defaultOpen} className="group/trace">
      <CollapsibleTrigger className={cn(row, 'outline-none transition-colors duration-120 hover:bg-well focus-visible:ring-2 focus-visible:ring-ring')}>{head}</CollapsibleTrigger>
      {why}
      <CollapsibleContent className="animate-rise pt-0.5 pr-2.5 pb-2.5 pl-9">{children}</CollapsibleContent>
    </Collapsible>
  );
}

export function Mark({ tone }: { tone: TraceTone }) {
  if (tone === 'live') return <Bud />;
  if (tone === 'done') return <CheckIcon className="size-[15px] text-success [&_path]:animate-draw [&_path]:[stroke-dasharray:24] motion-reduce:[&_path]:animate-none" strokeWidth={2.4} aria-hidden="true" />;
  if (tone === 'error') return <XIcon className="size-[15px] text-destructive" strokeWidth={2.4} aria-hidden="true" />;
  return null;
}
