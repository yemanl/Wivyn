import type { ConversationMetadata } from '@wivyn/accord';
import { MessageCircle, PlusIcon, XIcon } from 'lucide-react';
import { useEffect, useMemo, useRef, type KeyboardEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Dango } from '@/dango/Dango';
import { homePath } from '@/lib/path';
import { cn } from '@/lib/utils';
import { useConversationMood } from '@/transcript/use-mood';
import { neighbourOf, useTabs } from './tabs-store';

type Props = {
  conversations: readonly ConversationMetadata[];
  selectedId: string | null;
  /** False while another page (Hiraeth, settings) is in front: the tabs stay, none of them looks current. */
  current: boolean;
  open: (conversationId: string) => void;
  startNew: () => void;
  writable: boolean;
};

/**
 * The open conversations along the title strip (WIVYN-51), each named by its title. The Engine's selected conversation
 * is the active tab; a click focuses a tab, ⌘-click in the sidebar opens another, and the last tab cannot close.
 */
export function TabStrip({ conversations, selectedId, current, open, startNew, writable }: Props) {
  const { ids, close, reconcile } = useTabs();
  const byId = useMemo(() => new Map<string, ConversationMetadata>(conversations.filter(item => !item.archived).map(item => [item.conversationId, item])), [conversations]);
  useEffect(() => { reconcile(new Set(byId.keys()), selectedId); }, [byId, selectedId, reconcile]);
  const tabs = ids.flatMap(id => byId.get(id) ?? []);
  const strip = useRef<HTMLDivElement>(null);

  const shut = (id: string) => {
    if (tabs.length < 2) return;
    const next = id === selectedId ? neighbourOf(tabs.map(tab => tab.conversationId), id) : null;
    close(id);
    if (next) open(next);
  };
  // Arrow keys move between tabs and open them, as a tablist does; ⌫ or Delete closes the focused one.
  const onKeyDown = (event: KeyboardEvent, index: number) => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (step) {
      const next = tabs[(index + step + tabs.length) % tabs.length]!;
      event.preventDefault();
      open(next.conversationId);
      strip.current?.querySelectorAll<HTMLElement>('[role=tab]')[(index + step + tabs.length) % tabs.length]?.focus();
    } else if (event.key === 'Backspace' || event.key === 'Delete') shut(tabs[index]!.conversationId);
  };

  return (
    <div className="flex min-w-0 flex-1 items-center gap-1.5 [-webkit-app-region:no-drag]">
      <div ref={strip} role="tablist" aria-label="打开的对话" className="-my-1 flex min-w-0 items-center gap-2 overflow-x-auto px-px py-1 [scrollbar-width:none]">
        {tabs.map((tab, index) => {
          const selected = tab.conversationId === selectedId;
          return (
            <Tab key={tab.conversationId} item={tab} selected={selected} current={current && selected} closable={tabs.length > 1}
              onOpen={() => open(tab.conversationId)} onClose={() => shut(tab.conversationId)} onKeyDown={event => onKeyDown(event, index)} />
          );
        })}
      </div>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label="新标签页" disabled={!writable} onClick={startNew} className="size-[26px] shrink-0 rounded-[6px] text-subtle-foreground">
            <PlusIcon className="group-hover/button:animate-icon-beat motion-reduce:animate-none" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">新标签页</TooltipContent>
      </Tooltip>
    </div>
  );
}

type TabProps = { item: ConversationMetadata; selected: boolean; current: boolean; closable: boolean; onOpen: () => void; onClose: () => void; onKeyDown: (event: KeyboardEvent) => void };

function Tab({ item, selected, current, closable, onOpen, onClose, onKeyDown }: TabProps) {
  const { mood, live } = useConversationMood(item.conversationId);
  const where = item.project && [homePath(item.project.cwd), item.project.branch].filter(Boolean).join(' · ');
  // After Linear's tabs (WIVYN-53): every tab is a solid 26px plate with 6px corners; the one in front is white and
  // lifted by a hairline shadow, the rest sit a step lighter than the strip.
  return (
    <div className={cn(
      'group/tab relative flex h-[26px] w-[216px] min-w-[96px] shrink items-center rounded-[6px] text-[13px] transition-[background-color,color,box-shadow] duration-120',
      current ? 'bg-surface text-foreground shadow-(--shadow-tab)' : 'bg-tab text-subtle-foreground hover:bg-tab-hover hover:text-foreground',
    )}>
      <button type="button" role="tab" aria-selected={selected} tabIndex={selected ? 0 : -1} title={where ? `${item.title}\n${where}` : item.title}
        onClick={onOpen} onAuxClick={event => { if (event.button === 1 && closable) onClose(); }} onKeyDown={onKeyDown}
        className={cn('flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-[6px] pl-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring', closable ? 'pr-6' : 'pr-2.5')}>
        {/* The leading mark keeps every title on one line of start: the dango while Wivyn works, a quiet bubble otherwise. */}
        <span className="grid w-4 shrink-0 place-items-center">
          {live ? <Dango size="s" mood={mood} className="-my-1.5 scale-90" />
            : <MessageCircle className={cn('size-3.5 transition-colors duration-120', current ? 'text-petal' : 'text-disabled-foreground')} aria-hidden="true" />}
        </span>
        <span className="min-w-0 truncate">{item.title}</span>
      </button>
      {closable && (
        <button type="button" aria-label={`关闭 ${item.title}`} tabIndex={-1} onClick={onClose}
          className={cn('absolute right-1 grid size-[18px] place-items-center rounded-[4px] text-subtle-foreground outline-none transition-opacity duration-120 hover:bg-foreground/8 hover:text-foreground',
            current ? 'opacity-100' : 'opacity-0 group-hover/tab:opacity-100')}>
          <XIcon className="size-3" />
        </button>
      )}
    </div>
  );
}
