import type { ConversationMetadata } from '@wivyn/accord';
import { ChevronDown, FolderIcon, Plus, SunIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { SidebarGroup, SidebarGroupLabel, SidebarMenu } from '@/components/ui/sidebar';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { homePath } from '@/lib/path';
import { groupByProject } from './conversation-groups';
import { ConversationRow, type RowActions } from './ConversationRow';

type Item = ConversationMetadata;

/** Conversations grouped by project directory, the rest under 日常. */
export function ProjectGroups({
  items,
  activeId,
  actions,
  onNewConversation,
  writable = true,
}: {
  items: readonly Item[];
  activeId: string | null;
  actions: (item: Item) => RowActions;
  onNewConversation?: (cwd: string | null) => void;
  writable?: boolean;
}) {
  return groupByProject(items).map(group => (
    <Collapsible key={group.key} defaultOpen className="group/collapsible">
      <SidebarGroup className="py-1">
        <SidebarGroupLabel className="flex h-7 items-center justify-between px-2 text-xs font-medium text-sidebar-foreground/70">
          <CollapsibleTrigger
            className="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left hover:text-sidebar-foreground"
            title={group.cwd ? homePath(group.cwd) : undefined}
          >
            {group.cwd ? <FolderIcon className="size-3.5!" /> : <SunIcon className="size-3.5!" />}
            <span className="truncate">{group.label}</span>
          </CollapsibleTrigger>
          <div className="flex items-center gap-0.5">
            {onNewConversation && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    className="size-5 shrink-0 p-0 text-subtle-foreground opacity-0 transition-opacity hover:text-sidebar-foreground group-hover/collapsible:opacity-100 focus-visible:opacity-100"
                    aria-label={group.cwd ? `在「${group.label}」中新建对话` : '新建日常对话'}
                    disabled={!writable}
                    onClick={event => {
                      event.stopPropagation();
                      onNewConversation(group.cwd);
                    }}
                  >
                    <Plus className="size-3.5!" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="right">
                  {group.cwd ? `在「${group.label}」中新建对话` : '新建日常对话'}
                </TooltipContent>
              </Tooltip>
            )}
            <CollapsibleTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                className="size-5 shrink-0 p-0 text-subtle-foreground hover:text-sidebar-foreground"
                aria-label="展开或折叠"
              >
                <ChevronDown className="size-3! transition-transform group-data-[state=closed]/collapsible:-rotate-90" />
              </Button>
            </CollapsibleTrigger>
          </div>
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
