import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

/**
 * One action of a list row: an icon button with its name in a tooltip. `target` names the row's item for assistive
 * technology, so each row's button says what it acts on.
 */
export function RowAction({ label, target, onClick, disabled, children }: { label: string; target?: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label={target ? `${label}：${target}` : label} disabled={disabled} onClick={onClick} className="text-subtle-foreground hover:text-foreground">{children}</Button>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  );
}
