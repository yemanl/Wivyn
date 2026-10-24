import type { ConversationMetadata } from '@wivyn/accord';
import { DragDropProvider } from '@dnd-kit/react';
import { isSortable } from '@dnd-kit/react/sortable';
import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { SidebarGroup, SidebarGroupLabel, SidebarMenu, SidebarMenuItem, SidebarMenuSkeleton } from '@/components/ui/sidebar';
import { groupConversations, movePin } from './conversation-groups';
import { ConversationRow, SortableConversationRow, type RowActions } from './ConversationRow';
import type { Engine } from './EngineStatus';
import { useShell } from './shell-store';
import type { useConversations } from './use-conversations';
import { usePins } from './use-pins';
import { ProjectGroups } from './ProjectGroups';

type Props = { engine: Engine; conversations: ReturnType<typeof useConversations> };

/** Pins retain their manual order; project groups contain the remaining live conversations. */
export function ConversationGroups({ engine, conversations }: Props) {
  const { page, go } = useShell();
  const { state: pins, controller } = usePins();
  const { list, select, setArchived, rename } = conversations;
  const writable = engine === 'ready' || engine === 'no_model';

  if (list.status === 'loading') return <Group label="对话">{[0, 1, 2].map(n => <SidebarMenuItem key={n}><SidebarMenuSkeleton /></SidebarMenuItem>)}</Group>;
  if (list.status === 'failed') return <Group label="对话"><Hint>暂时读不到对话列表。</Hint></Group>;

  const { pinned, recent, archived } = groupConversations(list.value.conversations, pins.confirmed);
  const shownPins = pinned.map(item => item.conversationId);
  const pinsWritable = writable && pins.available && !pins.saving && !pins.unknown;
  const reorder = (from: number, to: number) => {
    if (pinsWritable && pins.confirmed && to >= 0 && to < shownPins.length) void controller.reorder(movePin(pins.confirmed, shownPins, from, to));
  };

  const actions = (item: ConversationMetadata, index = -1): RowActions => ({
    open: () => { go('conversation'); void select(item.conversationId); },
    setPinned: pinsWritable ? pinned => void controller.set({ conversationId: item.conversationId, pinned }) : undefined,
    moveUp: pinsWritable && index > 0 ? () => reorder(index, index - 1) : undefined,
    moveDown: pinsWritable && index >= 0 && index < shownPins.length - 1 ? () => reorder(index, index + 1) : undefined,
    setArchived: writable ? archived => void setArchived(item.conversationId, archived) : undefined,
    rename: writable ? title => void rename(item.conversationId, title) : undefined,
  });
  const active = (item: ConversationMetadata) => page === 'conversation' && item.conversationId === list.value.selectedConversationId;

  return (
    <>
      {(pinned.length > 0 || pins.notice) && (
        <Group label="置顶">
          <DragDropProvider onDragEnd={event => {
            const { source } = event.operation;
            if (!event.canceled && isSortable(source) && source.initialIndex !== source.index) reorder(source.initialIndex, source.index);
          }}>
            {pinned.map((item, index) => (
              <SortableConversationRow key={item.conversationId} index={index} disabled={!pinsWritable}
                item={item} active={active(item)} pinned actions={actions(item, index)} />
            ))}
          </DragDropProvider>
          {pins.notice && (
            <Hint>
              {pins.notice}
              {pins.retryable && <Button variant="link" size="xs" className="h-auto px-1" disabled={!writable} onClick={() => void controller.retry()}>重试</Button>}
            </Hint>
          )}
        </Group>
      )}
      {recent.length === 0 ? <Group label="对话"><Hint>{pinned.length ? '没有其他对话。' : '还没有对话。'}</Hint></Group> :
        <ProjectGroups items={recent} activeId={page === 'conversation' ? list.value.selectedConversationId : null} actions={actions} />}

      {archived.length > 0 && (
        <Group label="已归档" defaultOpen={false}>
          {archived.map(item => <ConversationRow key={item.conversationId} item={item} active={active(item)} pinned={false} actions={actions(item)} />)}
        </Group>
      )}
    </>
  );
}

function Group({ label, defaultOpen = true, children }: { label: string; defaultOpen?: boolean; children: ReactNode }) {
  return (
    <Collapsible defaultOpen={defaultOpen} className="group/collapsible">
      <SidebarGroup>
        <SidebarGroupLabel asChild>
          <CollapsibleTrigger className="w-fit gap-1 hover:text-sidebar-foreground">
            {label}
            <ChevronDown className="size-3! transition-transform group-data-[state=closed]/collapsible:-rotate-90" />
          </CollapsibleTrigger>
        </SidebarGroupLabel>
        <CollapsibleContent><SidebarMenu>{children}</SidebarMenu></CollapsibleContent>
      </SidebarGroup>
    </Collapsible>
  );
}

function Hint({ children }: { children: ReactNode }) {
  return <p className="px-2 py-1 text-xs text-subtle-foreground">{children}</p>;
}
