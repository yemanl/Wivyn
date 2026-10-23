import React from 'react';
import { ArrowLeft } from 'lucide-react';
import { Button } from './ui/button';
import { cn } from '../lib/utils';

/** Shared skeleton for every non-conversation view. Presentation only: domain owners keep refs, focus and state. */
export function PageHeader({ title, description, back, actions, className, ...props }: Omit<React.ComponentProps<'header'>, 'title'> & {
  title: React.ReactNode; description?: React.ReactNode; back?: React.ReactNode; actions?: React.ReactNode;
}) {
  return <header className={cn('flex flex-col gap-1 pt-6 pb-5', className)} {...props}>
    {back && <div className="-ml-2 mb-3">{back}</div>}
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1">{typeof title === 'string' ? <h2 className="text-xl font-semibold tracking-tight">{title}</h2> : title}</div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
    {description && <div className="max-w-[60ch] text-[13px] leading-relaxed text-subtle-foreground [&_p]:text-subtle-foreground">{description}</div>}
  </header>;
}

/** The back control keeps its full accessible name and visible text; it is the panel's existing focus owner. */
export function BackButton({ children, ref, ...props }: React.ComponentProps<typeof Button>) {
  return <Button ref={ref} type="button" variant="ghost" size="sm" className="text-muted-foreground hover:text-foreground" {...props}><ArrowLeft aria-hidden="true" />{children}</Button>;
}

/** Segmented view switcher; buttons keep aria-current instead of becoming ARIA tabs. */
export function PageTabs({ className, ...props }: React.ComponentProps<'nav'>) {
  return <nav className={cn('inline-flex w-fit items-center gap-0.5 rounded-lg bg-muted p-[3px]', className)} {...props} />;
}
export function PageTab({ active, className, ...props }: React.ComponentProps<'button'> & { active: boolean }) {
  return <button type="button" aria-current={active ? 'page' : undefined} className={cn(
    'h-7 rounded-md px-3 text-[13px] font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50',
    active && 'bg-foreground/10 text-foreground', className)} {...props} />;
}

/** A grouped list of rows inside one hairline card (rows separate with dividers, not boxes). */
export function RowGroup({ className, ...props }: React.ComponentProps<'ol'>) {
  return <ol className={cn('divide-y divide-border overflow-hidden rounded-xl border bg-card', className)} {...props} />;
}

export function Toolbar({ className, ...props }: React.ComponentProps<'div'>) {
  return <div className={cn('flex flex-wrap items-center gap-x-4 gap-y-2', className)} {...props} />;
}

const dateFormat = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** Human time with the exact saved instant kept in dateTime and the tooltip. */
export function Time({ value, className }: { value: string; className?: string }) {
  const date = new Date(value);
  return <time dateTime={value} title={value} className={className}>{Number.isNaN(date.getTime()) ? value : dateFormat.format(date)}</time>;
}
