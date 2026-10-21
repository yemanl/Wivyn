import React from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '../lib/utils';
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from './ui/item';

/** Presentation only. Slot keeps the native li, public hooks and ref; domain
 * consumers own every control, ordering rule and state lifetime. */
export function WorkRow({ icon: Icon, title, metadata, status, actions, children, className, ...props }: Omit<React.ComponentProps<'li'>, 'title'> & {
  icon?: LucideIcon;
  title?: React.ReactNode;
  metadata?: React.ReactNode;
  status?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return <Item asChild variant="outline" size="sm" className={cn('work-row', className)}>
    <li {...props}>
      {Icon && <ItemMedia variant="icon" aria-hidden="true" className="work-row-icon"><Icon aria-hidden="true" /></ItemMedia>}
      <ItemContent className="work-row-content">
        {title && <ItemTitle className="work-row-title line-clamp-none">{title}</ItemTitle>}
        {children}
        {metadata && <ItemDescription className="work-row-metadata line-clamp-none">{metadata}</ItemDescription>}
        {status && <div className="work-row-status">{status}</div>}
        {actions && <ItemActions className="work-row-actions">{actions}</ItemActions>}
      </ItemContent>
    </li>
  </Item>;
}
