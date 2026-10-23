import type { ConversationMetadata } from '@wivyn/contracts';
import { PointerActivationConstraints, PointerSensor } from '@dnd-kit/dom';
import { useSortable } from '@dnd-kit/react/sortable';
import { Archive, ArchiveRestore, ArrowDown, ArrowUp, MoreHorizontal, Pin, PinOff } from 'lucide-react';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { SidebarMenuAction, SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar';
import { cn } from '@/lib/utils';

export type RowActions = {
  open: () => void;
  /** Absent when pins cannot change right now (unread, saving, or an unknown outcome). */
  setPinned?: ((pinned: boolean) => void) | undefined;
  /** Keyboard-friendly reorder for pinned rows; absent at the ends of the list. */
  moveUp?: (() => void) | undefined;
  moveDown?: (() => void) | undefined;
  setArchived?: ((archived: boolean) => void) | undefined;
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

function RowBody({ item, active, pinned, actions }: Props) {
  const { setPinned, moveUp, moveDown, setArchived } = actions;
  return (
    <>
      <SidebarMenuButton isActive={active} onClick={actions.open} className={cn(item.archived && 'text-subtle-foreground')}>
        <span>{item.title}</span>
      </SidebarMenuButton>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <SidebarMenuAction showOnHover aria-label={`${item.title} 的操作`}><MoreHorizontal /></SidebarMenuAction>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="right" align="start">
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
