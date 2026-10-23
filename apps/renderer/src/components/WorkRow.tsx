import React from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '../lib/utils';
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from './ui/item';

/** Presentation only. Slot keeps the native li, public hooks and ref; domain
 * consumers own every control, ordering rule and state lifetime. A row has no
 * frame of its own: the surrounding RowGroup draws one card with dividers. */
export function WorkRow({ icon: Icon, title, metadata, status, actions, children, className, ...props }: Omit<React.ComponentProps<'li'>, 'title'> & {
  icon?: LucideIcon;
  title?: React.ReactNode;
  metadata?: React.ReactNode;
  status?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return <Item asChild variant="default" className={cn('work-row relative items-start gap-3 rounded-none px-4 py-3', className)}>
    <li {...props}>
      {Icon && <ItemMedia variant="icon" aria-hidden="true" className="work-row-icon mt-0.5 text-subtle-foreground"><Icon aria-hidden="true" /></ItemMedia>}
      <ItemContent className="work-row-content min-w-0 gap-1">
        {title && <ItemTitle className="work-row-title line-clamp-none w-full">{title}</ItemTitle>}
        {children}
        {metadata && <ItemDescription className="work-row-metadata line-clamp-none text-xs text-subtle-foreground">{metadata}</ItemDescription>}
        {status && <div className="work-row-status text-xs text-subtle-foreground">{status}</div>}
        {actions && <ItemActions className="work-row-actions mt-1 flex-wrap">{actions}</ItemActions>}
      </ItemContent>
    </li>
  </Item>;
}

/** The unread marker: a pale dot, never an edge line. */
export function UnreadDot() {
  return <span aria-hidden="true" className="work-row-unread inline-block size-1.5 shrink-0 rounded-full bg-accent" />;
}
