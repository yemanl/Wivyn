import { useLayoutEffect, useRef } from 'react';
import { DragDropProvider, useDragDropManager, useDragDropMonitor } from '@dnd-kit/react';
import { useSortable } from '@dnd-kit/react/sortable';
import { Feedback, KeyboardSensor, PointerSensor, PointerActivationConstraints, StyleInjector, defaultPreset } from '@dnd-kit/dom';
import { SortableKeyboardPlugin } from '@dnd-kit/dom/sortable';
import { GripVertical, Pin } from 'lucide-react';
import type { ConversationPinsReorder } from '@wivyn/contracts';
import type { PinPresentation } from './conversation-pins';
import { reorderVisiblePins } from './conversation-pin-order';
import { SidebarMenu, SidebarMenuAction, SidebarMenuButton, SidebarMenuItem } from './components/ui/sidebar';

// Programmatic stop needs the SDK's activation cleanup as well as operation stop.
class PinPointerSensor extends PointerSensor { cancelActivation() { this.cleanup(); } }
class PinKeyboardSensor extends KeyboardSensor { cancelActivation() { this.cleanup(); } }
const sensors = [
  { plugin: PinPointerSensor, options: { activationConstraints: [new PointerActivationConstraints.Distance({ value: 4 })] } },
  { plugin: PinKeyboardSensor, options: { preventActivation: (event: KeyboardEvent) => event.isComposing || event.keyCode === 229 } },
];
const plugins = [...defaultPreset.plugins.filter(plugin => plugin !== Feedback), Feedback.configure({ feedback: 'move', dropAnimation: null, keyboardTransition: { duration: 0 } })];
type Conversation = { conversationId: string; title: string; archived: boolean };
type Props = {
  items: readonly Conversation[]; orderedPins: readonly string[]; pins: PinPresentation;
  selected: string; selectionDisabled: boolean; connected: boolean; filter: string;
  onSelect(id: string): void; onReorder(input: ConversationPinsReorder): void;
};

export function SavedConversations(props: Props) {
  return <DragDropProvider sensors={sensors} plugins={plugins}><ConversationList {...props} /></DragDropProvider>;
}

function ConversationList({ items, orderedPins, pins, selected, selectionDisabled, connected, filter, onSelect, onReorder }: Props) {
  const manager = useDragDropManager();
  const composing = useRef(false);
  const gesture = useRef<{ signature: string; revision: number; order: string[]; visible: string[] } | null>(null);
  const visiblePins = items.filter(item => orderedPins.includes(item.conversationId)).map(item => item.conversationId);
  const unavailable = selectionDisabled || !connected || !pins.available;
  const guarded = unavailable || orderedPins.length !== pins.confirmed?.conversationIds.length || pins.saving || !!pins.uncertain || !!pins.orderUncertain;
  const signature = JSON.stringify([pins.confirmed?.revision, orderedPins, visiblePins, filter, guarded]);
  // Load the SDK feedback rules as local CSS; never relax the app's style CSP.
  useLayoutEffect(() => { manager?.registry.plugins.unregister(StyleInjector); }, [manager]);
  function cancel() {
    if (!gesture.current || !manager) return;
    gesture.current = null;
    for (const sensor of manager.sensors) if (sensor instanceof PinPointerSensor || sensor instanceof PinKeyboardSensor) sensor.cancelActivation();
    manager.actions.stop({ canceled: true });
  }
  useLayoutEffect(() => { if (gesture.current?.signature !== signature) cancel(); }, [signature]);
  useDragDropMonitor({
    onBeforeDragStart(event) {
      if (guarded || composing.current || !pins.confirmed) { event.preventDefault(); return; }
      gesture.current = { signature, revision: pins.confirmed.revision, order: [...orderedPins], visible: [...visiblePins] };
    },
    onDragEnd(event) {
      const original = gesture.current; gesture.current = null;
      if (event.canceled || !original || original.signature !== signature || guarded || composing.current) return;
      const { source, target } = event.operation;
      if (!source || !target) return;
      const order = reorderVisiblePins(original.order, original.visible, String(source.id), String(target.id));
      if (order) onReorder({ expectedRevision: original.revision, conversationIds: order });
    },
  });
  return <nav aria-label="Saved conversations" onCompositionStartCapture={() => { composing.current = true; cancel(); }} onCompositionEndCapture={() => { composing.current = false; }} onKeyDownCapture={event => {
    if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
      if (event.key === 'Enter' || event.key === ' ' || gesture.current) { event.preventDefault(); event.stopPropagation(); cancel(); }
    }
  }}>
    <SidebarMenu>{items.map((item, index) => <ConversationRow key={item.conversationId} item={item} index={index} pinned={orderedPins.includes(item.conversationId)} selected={selected === item.conversationId} selectionDisabled={selectionDisabled} unavailable={unavailable} guarded={guarded} onSelect={onSelect} />)}</SidebarMenu>
  </nav>;
}

function ConversationRow({ item, index, pinned, selected, selectionDisabled, unavailable, guarded, onSelect }: {
  item: Conversation; index: number; pinned: boolean; selected: boolean; selectionDisabled: boolean; unavailable: boolean; guarded: boolean; onSelect(id: string): void;
}) {
  // Feedback/keyboard targeting are library-owned; only Engine ACKs reorder rows.
  const { sourceRef, targetRef, isDragging, isDropping, isDropTarget } = useSortable({ id: item.conversationId, index, disabled: guarded || !pinned, transition: null, plugins: [SortableKeyboardPlugin] });
  return <SidebarMenuItem ref={targetRef} className="conversation-row data-pin-dragging:opacity-60 data-pin-drop-target:rounded-md data-pin-drop-target:ring-1 data-pin-drop-target:ring-ring" data-conversation-id={item.conversationId} data-pin-dragging={isDragging || undefined} data-pin-drop-target={isDropTarget || undefined}>
    <SidebarMenuButton type="button" isActive={selected} disabled={selectionDisabled} className="text-secondary-foreground data-active:text-foreground" aria-describedby={pinned ? `pin-${item.conversationId}` : undefined} aria-current={selected ? 'page' : undefined} onClick={() => onSelect(item.conversationId)}>
      {pinned && <Pin aria-hidden="true" className="text-subtle-foreground" />}<span className={item.archived ? 'text-subtle-foreground' : undefined}>{item.title}{item.archived ? ' (archived)' : ''}</span>
    </SidebarMenuButton>
    {pinned && <><span id={`pin-${item.conversationId}`} className="conversation-pin-indicator sr-only">Pinned</span><SidebarMenuAction ref={sourceRef} showOnHover type="button" disabled={unavailable} aria-disabled={guarded || isDropping} aria-label={`Reorder pinned conversation: ${item.title}`} className="cursor-grab text-subtle-foreground"><GripVertical aria-hidden="true" /></SidebarMenuAction></>}
  </SidebarMenuItem>;
}
