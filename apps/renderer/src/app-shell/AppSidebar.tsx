import { Brain, Search, Settings, SquarePen, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarHeader, SidebarInput, SidebarMenu, SidebarMenuButton, SidebarMenuItem,
} from '@/components/ui/sidebar';
import { ConversationGroups } from './ConversationGroups';
import { InboxLink } from './InboxLink';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { Engine } from './EngineStatus';
import { useShell } from './shell-store';
import type { useConversations } from './use-conversations';

type Props = { engine: Engine; conversations: ReturnType<typeof useConversations> };

/** Three blocks: the wordmark with New conversation and the feature links; the conversations; Settings at the foot. */
export function AppSidebar({ engine, conversations }: Props) {
  const { page, go } = useShell();
  const [query, setQuery] = useState('');
  const filterInput = useRef<HTMLInputElement>(null);
  // A lost Engine makes the window read-only.
  const writable = engine === 'ready' || engine === 'no_model';

  return (
    <Sidebar variant="inset">
      <SidebarHeader>
        <div className="flex h-8 items-center justify-between pl-2">
          <span className="text-sm font-semibold tracking-wide">Wivyn</span>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label="新对话" disabled={!writable}
                onClick={() => { setQuery(''); go('conversation'); void conversations.startNew(); }}>
                <SquarePen />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">新对话</TooltipContent>
          </Tooltip>
        </div>
        <SidebarMenu>
          <InboxLink active={page === 'inbox'} open={() => go('inbox')} />
          <SidebarMenuItem>
            <SidebarMenuButton isActive={page === 'memories'} onClick={() => go('memories')}><Brain /><span>记忆</span></SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        <div className="relative mt-2">
          <Search aria-hidden="true" className="pointer-events-none absolute top-2 left-2 size-4 text-subtle-foreground" />
          <SidebarInput ref={filterInput} aria-label="筛选对话" placeholder="筛选对话" value={query}
            className="pr-8 pl-8" onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Escape' && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
                event.preventDefault();
                setQuery('');
              }
            }} />
          {query && <Button variant="ghost" size="icon-xs" aria-label="清空筛选" className="absolute top-1 right-1"
            onClick={() => { setQuery(''); filterInput.current?.focus(); }}><X /></Button>}
        </div>
      </SidebarHeader>

      <SidebarContent>
        <ConversationGroups engine={engine} conversations={conversations} query={query} />
      </SidebarContent>

      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton isActive={page === 'settings'} onClick={() => go('settings')}><Settings /><span>设置</span></SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  );
}
