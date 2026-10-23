import type { LucideIcon } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useCopy } from '@/inspector/Inspector';
import { cn } from '@/lib/utils';
import type { Tone } from './describe';

const toneColor: Record<Tone, string> = {
  success: 'bg-success', waiting: 'bg-waiting', risk: 'bg-destructive', quiet: 'bg-disabled-foreground', live: 'bg-live',
};
export const toneText: Record<Tone, string> = {
  success: 'text-success', waiting: 'text-waiting', risk: 'text-destructive', quiet: 'text-subtle-foreground', live: 'text-live',
};

/** A state dot. It never carries meaning alone: a label always sits next to it. */
export function Dot({ tone, className }: { tone: Tone; className?: string }) {
  return <span aria-hidden="true" className={cn('inline-block size-1.5 shrink-0 rounded-full', toneColor[tone], className)} />;
}

export type Fact = { icon: LucideIcon; text: string; hint: string };

/** The few things to know about a capability, each a short phrase; the full statement waits in a tooltip. */
export function Facts({ items }: { items: Fact[] }) {
  return (
    <ul aria-label="须知" className="flex flex-wrap gap-1.5 px-3">
      {items.map(({ icon: Icon, text, hint }) => (
        <li key={text}>
          <Tooltip>
            <TooltipTrigger asChild>
              <span tabIndex={0} className="flex h-6 cursor-default items-center gap-1.5 rounded-md bg-muted px-2 text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
                <Icon className="size-3.5 text-subtle-foreground" aria-hidden="true" />{text}
              </span>
            </TooltipTrigger>
            <TooltipContent side="bottom" className="max-w-72">{hint}</TooltipContent>
          </Tooltip>
        </li>
      ))}
    </ul>
  );
}

/** A 64-hex identity, shortened to what a person can compare; click copies the whole. */
export function Fingerprint({ value, label = '指纹' }: { value: string; label?: string }) {
  const [copied, copy] = useCopy();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" onClick={() => void copy(value)} aria-label={`复制${label} ${value}`}
          className="relative rounded-sm font-mono text-[11px] tracking-tight text-subtle-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50">
          {value.slice(0, 4)}·{value.slice(4, 8)}…{value.slice(-4)}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-80 font-mono text-[11px] break-all">{copied ? '已复制' : value}</TooltipContent>
    </Tooltip>
  );
}

/** A literal the owner types elsewhere, e.g. an environment variable. */
export function Code({ children }: { children: ReactNode }) {
  return <code className="rounded-sm border bg-background px-1 py-px font-mono text-[11px] text-muted-foreground">{children}</code>;
}

/** Key–value facts in the open row: quiet labels, values in ink. */
export function Details({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">
      {rows.map(([key, value]) => (
        <div key={key} className="contents">
          <dt className="text-subtle-foreground">{key}</dt>
          <dd className="min-w-0 text-muted-foreground">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A quiet status line under a list: loading, stale or failed. */
export function Note({ tone = 'quiet', children }: { tone?: Tone; children: ReactNode }) {
  return <p role="status" className={cn('px-3 text-xs', toneText[tone])}>{children}</p>;
}

/**
 * Brings a just-opened confirmation into view; the owner asked for it, so it should not wait below
 * the fold. Only the page's own scroller moves: scrollIntoView would also shift the fixed shell.
 */
export function Reveal({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    const scroller = el?.closest<HTMLElement>('[data-scroller]');
    if (!el || !scroller) return;
    const below = el.getBoundingClientRect().bottom + 24 - scroller.getBoundingClientRect().bottom;
    if (below > 0) scroller.scrollBy({ top: below, behavior: 'smooth' });
  }, []);
  return <div ref={box}>{children}</div>;
}
