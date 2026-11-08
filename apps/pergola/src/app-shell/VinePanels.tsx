import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import type { VinePanel } from '@/vines/types';

/** The panels' buttons at the end of the title bar; the open one reads as pressed. */
export function PanelButtons({ panels, open, onToggle }: { panels: readonly VinePanel[]; open: string | null; onToggle: (id: string) => void }) {
  if (!panels.length) return null;
  return (
    <div className="flex items-center gap-0.5 [-webkit-app-region:no-drag]">
      {panels.map(({ id, label, icon: Icon }) => (
        <Tooltip key={id}>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={label} aria-pressed={open === id} onClick={() => onToggle(id)}
              className={cn('text-subtle-foreground', open === id && 'bg-tint text-highlight-foreground hover:bg-highlight hover:text-highlight-foreground')}>
              <Icon aria-hidden="true" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{label}</TooltipContent>
        </Tooltip>
      ))}
    </div>
  );
}

/** The open panel beside the conversation, given afresh for each conversation. */
export function PanelHost({ panel, conversationId, writable }: { panel: VinePanel; conversationId: string; writable: boolean }) {
  const { Panel, label } = panel;
  return (
    <aside aria-label={label} className="relative flex w-[min(440px,45%)] shrink-0 flex-col border-l border-border bg-surface">
      <Panel key={conversationId} conversationId={conversationId} writable={writable} />
    </aside>
  );
}
