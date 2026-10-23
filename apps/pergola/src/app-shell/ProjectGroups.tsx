import type { ConversationMetadata } from '@wivyn/accord';
import { ChevronDown, FolderIcon, SunIcon } from 'lucide-react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { SidebarGroup, SidebarGroupLabel, SidebarMenu } from '@/components/ui/sidebar';
import { homePath } from '@/lib/path';
import { groupByProject } from './conversation-groups';
import { ConversationRow, type RowActions } from './ConversationRow';

type Item = ConversationMetadata & { cwd: string | null };

/** Draft for WIVYN-41: the conversations block grouped by project directory, the rest under 日常. */
export function ProjectGroups({ items, activeId, actions }: { items: readonly Item[]; activeId: string | null; actions: (item: Item) => RowActions }) {
  return groupByProject(items).map(group => (
    <Collapsible key={group.key} defaultOpen className="group/collapsible">
      <SidebarGroup className="py-1">
        <SidebarGroupLabel asChild>
          <CollapsibleTrigger className="w-full gap-1.5 hover:text-sidebar-foreground" title={group.cwd ? homePath(group.cwd) : undefined}>
            {group.cwd ? <FolderIcon className="size-3.5!" /> : <SunIcon className="size-3.5!" />}
            <span className="truncate">{group.label}</span>
            <ChevronDown className="ml-auto size-3! transition-transform group-data-[state=closed]/collapsible:-rotate-90" />
          </CollapsibleTrigger>
        </SidebarGroupLabel>
        <CollapsibleContent>
          <SidebarMenu>
            {group.items.map(item => <ConversationRow key={item.conversationId} item={item} active={item.conversationId === activeId} pinned={false} actions={actions(item)} />)}
          </SidebarMenu>
        </CollapsibleContent>
      </SidebarGroup>
    </Collapsible>
  ));
}
