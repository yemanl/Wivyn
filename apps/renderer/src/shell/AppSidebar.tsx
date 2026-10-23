import { useRef } from 'react';
import type { ReactNode, Ref } from 'react';
import { Blocks, BookOpen, Inbox, Search, SquarePen, X } from 'lucide-react';
import { Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupLabel, SidebarHeader, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group';
import { CONVERSATION_FILTER_LIMIT } from '../conversation-filter';

type Launcher = { label: string; icon: typeof Inbox; ref: Ref<HTMLButtonElement>; disabled: boolean; onOpen(): void };

export function AppSidebar({ filter, onFilter, count, empty, outside, createDisabled, onCreate, inbox, memories, skills, pinStatus, children }: {
  filter: string; onFilter(value: string): void;
  count: string; empty: boolean; outside: string | null;
  createDisabled: boolean; onCreate(): void;
  inbox: Omit<Launcher, 'label' | 'icon'>; memories: Omit<Launcher, 'label' | 'icon'>; skills: Omit<Launcher, 'label' | 'icon'>;
  pinStatus: ReactNode; children: ReactNode;
}) {
  const composing = useRef(false);
  return <aside className="conversation-sidebar h-full py-2 pl-2" aria-label="Conversations">
    <Sidebar collapsible="none" className="h-full w-full rounded-xl border border-sidebar-border">
      <SidebarHeader className="gap-3 px-3 pt-4 in-data-[titlebar=inset]:pt-10">
        <h1 className="px-2 text-[15px] font-semibold tracking-tight text-foreground">Wivyn</h1>
        <SidebarMenu>
          <SidebarMenuItem><SidebarMenuButton type="button" disabled={createDisabled} onClick={() => { onFilter(''); onCreate(); }}><SquarePen aria-hidden="true" /><span>New conversation</span></SidebarMenuButton></SidebarMenuItem>
          <SidebarLauncher label="Routines & inbox" icon={Inbox} {...inbox} />
        </SidebarMenu>
        <div onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }} onKeyDown={event => {
          // Own Escape even during composition so the transcript Find stays intact.
          if (event.key !== 'Escape' && event.key !== 'Enter') return;
          event.stopPropagation();
          if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
            if (event.target instanceof HTMLButtonElement) event.preventDefault();
            return;
          }
          if (event.key === 'Escape') { event.preventDefault(); onFilter(''); }
          if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault();
        }}>
          <label htmlFor="conversation-filter" className="sr-only">Filter conversations</label>
          <InputGroup className="h-8 border-transparent bg-sidebar-accent/60 dark:bg-sidebar-accent/60">
            <InputGroupAddon><Search aria-hidden="true" /></InputGroupAddon>
            <InputGroupInput id="conversation-filter" type="text" autoComplete="off" placeholder="Search" maxLength={CONVERSATION_FILTER_LIMIT} value={filter}
              aria-describedby="conversation-filter-count" onChange={event => onFilter(event.target.value)} />
            {filter && <InputGroupAddon align="inline-end"><InputGroupButton size="icon-xs" aria-label="Clear conversation filter" onClick={() => { if (!composing.current) onFilter(''); }}><X aria-hidden="true" /></InputGroupButton></InputGroupAddon>}
          </InputGroup>
        </div>
      </SidebarHeader>
      <SidebarContent className="px-1">
        <SidebarGroup>
          <SidebarGroupLabel>Conversations</SidebarGroupLabel>
          <p id="conversation-filter-count" className="conversation-filter-count sr-only" role="status" aria-live="polite">{count}</p>
          {empty && <p className="px-2 py-1.5 text-xs text-subtle-foreground">No matching conversations</p>}
          {outside && <p className="conversation-filter-outside px-2 pb-2 text-xs text-subtle-foreground">Current conversation is outside the filter: {outside}</p>}
          {children}
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter className="px-3 pb-3">
        {pinStatus}
        <nav aria-label="Workspace panels"><SidebarMenu>
          <SidebarLauncher label="Memories" icon={BookOpen} {...memories} />
          <SidebarLauncher label="Skills & actions" icon={Blocks} {...skills} />
        </SidebarMenu></nav>
      </SidebarFooter>
    </Sidebar>
  </aside>;
}

function SidebarLauncher({ label, icon: Icon, ref, disabled, onOpen }: Launcher) {
  return <SidebarMenuItem><SidebarMenuButton ref={ref} type="button" disabled={disabled} onClick={onOpen}><Icon aria-hidden="true" /><span>{label}</span></SidebarMenuButton></SidebarMenuItem>;
}
