import type { ConversationMetadata } from '@wivyn/contracts';
import { DragDropProvider } from '@dnd-kit/react';
import { isSortable } from '@dnd-kit/react/sortable';
import { ChevronDown } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { SidebarGroup, SidebarGroupLabel, SidebarMenu, SidebarMenuItem, SidebarMenuSkeleton } from '@/components/ui/sidebar';
import { groupConversations, movePin } from './conversation-groups';
import { ConversationRow, SortableConversationRow, type RowActions } from './ConversationRow';
import type { Engine } from './EngineStatus';
import { useShell } from './shell-store';
import type { useConversations } from './use-conversations';
import { usePins } from './use-pins';

type Props = { engine: Engine; conversations: ReturnType<typeof useConversations>; query: string };

/** The middle block: Pinned (owner-ordered), Conversations (newest first) and Archived (folded away). */
export function ConversationGroups({ engine, conversations, query }: Props) {
  const { page, go } = useShell();
  const { state: pins, controller } = usePins();
  const { list, select, setArchived } = conversations;
  const writable = engine === 'ready' || engine === 'no_model';

  if (list.status === 'loading') return <Group label="对话">{[0, 1, 2].map(n => <SidebarMenuItem key={n}><SidebarMenuSkeleton /></SidebarMenuItem>)}</Group>;
  if (list.status === 'failed') return <Group label="对话"><Hint>暂时读不到对话列表。</Hint></Group>;

  const groups = groupConversations(list.value.conversations, pins.confirmed);
  const filter = query.trim().toLocaleLowerCase();
  const filtering = filter.length > 0;
  const matches = (item: ConversationMetadata) => item.title.toLocaleLowerCase().includes(filter);
  const pinned = groups.pinned.filter(matches);
  const recent = groups.recent.filter(matches);
  const archived = groups.archived.filter(matches);
  const selected = list.value.conversations.find(item => item.conversationId === list.value.selectedConversationId);
  const selectedHidden = filtering && page === 'conversation' && selected && !matches(selected);
  const noResults = filtering && pinned.length + recent.length + archived.length === 0;
  const shownPins = pinned.map(item => item.conversationId);
  const pinsWritable = writable && pins.available && !pins.saving && !pins.unknown;
  const reorderable = pinsWritable && !filtering;
  const reorder = (from: number, to: number) => {
    if (reorderable && pins.confirmed && to >= 0 && to < shownPins.length) void controller.reorder(movePin(pins.confirmed, shownPins, from, to));
  };

  const actions = (item: ConversationMetadata, index = -1): RowActions => ({
    open: () => { go('conversation'); void select(item.conversationId); },
    setPinned: pinsWritable ? pinned => void controller.set({ conversationId: item.conversationId, pinned }) : undefined,
    moveUp: reorderable && index > 0 ? () => reorder(index, index - 1) : undefined,
    moveDown: reorderable && index >= 0 && index < shownPins.length - 1 ? () => reorder(index, index + 1) : undefined,
    setArchived: writable ? archived => void setArchived(item.conversationId, archived) : undefined,
  });
  const active = (item: ConversationMetadata) => page === 'conversation' && item.conversationId === list.value.selectedConversationId;

  return (
    <>
      {selectedHidden && <Hint>当前对话不在筛选结果中。</Hint>}
      {noResults && <Hint><span role="status">没有匹配的对话。</span></Hint>}
      {(groups.pinned.length > 0 || pins.notice) && (
        <Group label="置顶" filtering={filtering} hidden={filtering && pinned.length === 0 && !pins.notice}>
          <DragDropProvider onDragEnd={event => {
            const { source } = event.operation;
            if (!event.canceled && isSortable(source) && source.initialIndex !== source.index) reorder(source.initialIndex, source.index);
          }}>
            {pinned.map((item, index) => filtering
              ? <ConversationRow key={item.conversationId} item={item} active={active(item)} pinned actions={actions(item, index)} />
              : <SortableConversationRow key={item.conversationId} index={index} disabled={!reorderable}
                  item={item} active={active(item)} pinned actions={actions(item, index)} />)}
          </DragDropProvider>
          {pins.notice && (
            <Hint>
              {pins.notice}
              {pins.retryable && <Button variant="link" size="xs" className="h-auto px-1" disabled={!writable} onClick={() => void controller.retry()}>重试</Button>}
            </Hint>
          )}
        </Group>
      )}
      <Group label="对话" filtering={filtering} hidden={filtering && recent.length === 0}>
        {!filtering && recent.length === 0 && <Hint>{pinned.length ? '没有其他对话。' : '还没有对话。'}</Hint>}
        {recent.map(item => <ConversationRow key={item.conversationId} item={item} active={active(item)} pinned={false} actions={actions(item)} />)}
      </Group>
      {groups.archived.length > 0 && (
        <Group label="已归档" defaultOpen={false} filtering={filtering} hidden={filtering && archived.length === 0}>
          {archived.map(item => <ConversationRow key={item.conversationId} item={item} active={active(item)} pinned={false} actions={actions(item)} />)}
        </Group>
      )}
    </>
  );
}

function Group({ label, defaultOpen = true, filtering = false, hidden = false, children }: {
  label: string; defaultOpen?: boolean; filtering?: boolean; hidden?: boolean; children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <Collapsible open={filtering || open} onOpenChange={next => { if (!filtering) setOpen(next); }} hidden={hidden} className="group/collapsible">
      <SidebarGroup>
        <SidebarGroupLabel asChild>
          <CollapsibleTrigger disabled={filtering} className="w-fit gap-1 hover:text-sidebar-foreground">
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
