import type { ConversationMetadata } from '@wivyn/accord';
import { PointerActivationConstraints, PointerSensor } from '@dnd-kit/dom';
import { useSortable } from '@dnd-kit/react/sortable';
import { Archive, ArchiveRestore, ArrowDown, ArrowUp, MoreHorizontal, PenLine, Pin, PinOff, SquareArrowOutUpRight } from 'lucide-react';
import { useRef, useState } from 'react';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { SidebarMenuAction, SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar';
import { Dango } from '@/dango/Dango';
import { cn } from '@/lib/utils';
import { useConversationMood } from '@/transcript/use-mood';

export type RowActions = {
  /** In the active tab, or in a new tab beside it (⌘-click, middle-click or the menu). */
  open: (newTab?: boolean) => void;
  /** Absent when pins cannot change right now (unread, saving, or an unknown outcome). */
  setPinned?: ((pinned: boolean) => void) | undefined;
  /** Keyboard-friendly reorder for pinned rows; absent at the ends of the list. */
  moveUp?: (() => void) | undefined;
  moveDown?: (() => void) | undefined;
  setArchived?: ((archived: boolean) => void) | undefined;
  rename?: ((title: string) => void) | undefined;
};

type Props = { item: ConversationMetadata; active: boolean; pinned: boolean; actions: RowActions };

/** One conversation in the sidebar, with its menu of pin, order and archive actions. */
export function ConversationRow({ item, active, pinned, actions }: Props) {
  return (
    <SidebarMenuItem>
      <RowBody item={item} active={active} pinned={pinned} actions={actions} />
    </SidebarMenuItem>
  );
}

// The whole row is a button, which dnd-kit's default sensor refuses to drag from. Drag starts after
// a 5px move, so a click still opens the conversation; only the row's menu button never drags.
const sensors = [PointerSensor.configure({
  activationConstraints: [new PointerActivationConstraints.Distance({ value: 5 })],
  preventActivation: event => event.target instanceof Element && !!event.target.closest('[data-sidebar=menu-action]'),
})];

/** A pinned row the owner can drag to reorder. */
export function SortableConversationRow({ index, disabled, ...props }: Props & { index: number; disabled: boolean }) {
  const { ref, isDragging } = useSortable({ id: props.item.conversationId, index, disabled, sensors });
  return (
    <SidebarMenuItem ref={ref} className={cn(isDragging && 'z-10 rounded-md bg-sidebar shadow-sm')}>
      <RowBody {...props} />
    </SidebarMenuItem>
  );
}

const TITLE_MAX = 100;

function RowBody({ item, active, pinned, actions }: Props) {
  const { setPinned, moveUp, moveDown, setArchived, rename } = actions;
  const [renaming, setRenaming] = useState(false);
  // The menu hands focus back to its trigger as it closes; skip that once so the title field keeps it.
  const keepFocus = useRef(false);

  if (renaming) {
    const finish = (title: string | null) => {
      setRenaming(false);
      if (title !== null && title.trim() && title.trim() !== item.title) rename?.(title.trim());
    };
    return (
      <Input autoFocus aria-label="对话标题" defaultValue={item.title} maxLength={TITLE_MAX} className="h-8 bg-background text-sm"
        onFocus={event => event.currentTarget.select()}
        onBlur={() => finish(null)}
        onKeyDown={event => {
          // Enter during IME composition picks a candidate; it must not save.
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'Enter') finish(event.currentTarget.value);
          if (event.key === 'Escape') finish(null);
        }} />
    );
  }

  return (
    <>
      <SidebarMenuButton isActive={active} className={cn(item.archived && 'text-subtle-foreground')}
        onClick={event => actions.open(event.metaKey || event.ctrlKey)}
        onAuxClick={event => { if (event.button === 1) actions.open(true); }}>
        {active && <LiveMark conversationId={item.conversationId} />}
        <span>{item.title}</span>
      </SidebarMenuButton>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <SidebarMenuAction showOnHover aria-label={`${item.title} 的操作`}><MoreHorizontal /></SidebarMenuAction>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="right" align="start"
          onCloseAutoFocus={event => { if (keepFocus.current) { keepFocus.current = false; event.preventDefault(); } }}>
          {!item.archived && (
            <DropdownMenuItem onSelect={() => actions.open(true)}>
              <SquareArrowOutUpRight /> 在新标签页打开
            </DropdownMenuItem>
          )}
          {!item.archived && (
            <DropdownMenuItem disabled={!rename} onSelect={() => { keepFocus.current = true; setRenaming(true); }}>
              <PenLine /> 重命名
            </DropdownMenuItem>
          )}
          {!item.archived && (
            <DropdownMenuItem disabled={!setPinned} onSelect={() => setPinned?.(!pinned)}>
              {pinned ? <><PinOff /> 取消置顶</> : <><Pin /> 置顶</>}
            </DropdownMenuItem>
          )}
          {pinned && !item.archived && <>
            <DropdownMenuItem disabled={!moveUp} onSelect={moveUp}><ArrowUp /> 上移</DropdownMenuItem>
            <DropdownMenuItem disabled={!moveDown} onSelect={moveDown}><ArrowDown /> 下移</DropdownMenuItem>
          </>}
          {!item.archived && <DropdownMenuSeparator />}
          <DropdownMenuItem disabled={!setArchived} onSelect={() => setArchived?.(!item.archived)}>
            {item.archived ? <><ArchiveRestore /> 恢复</> : <><Archive /> 归档</>}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

/** While Wivyn works in the open conversation, its row carries the small dango doing the same thing. */
function LiveMark({ conversationId }: { conversationId: string }) {
  const { mood, live } = useConversationMood(conversationId);
  return live ? <Dango size="s" mood={mood} className="-my-1" /> : null;
}
