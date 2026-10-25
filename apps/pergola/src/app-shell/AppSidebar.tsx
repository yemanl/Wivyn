import { Archive, ArrowLeft, Brain, ChevronDown, FolderPlus, Info, Plug, Settings, Sprout, SquarePen, SlidersHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Sidebar, SidebarContent, SidebarHeader, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar';
import { ConversationGroups } from './ConversationGroups';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { Engine } from './EngineStatus';
import { useShell, type SettingsSection } from './shell-store';
import type { useConversations } from './use-conversations';

const sections = [
  { id: 'model', label: '模型', icon: SlidersHorizontal },
  { id: 'vines', label: 'Vines', icon: Plug },
  { id: 'graft', label: 'Graft', icon: Sprout },
  { id: 'archive', label: '归档', icon: Archive },
  { id: 'about', label: '关于', icon: Info },
] satisfies { id: SettingsSection; label: string; icon: typeof Info }[];

type Props = { engine: Engine; conversations: ReturnType<typeof useConversations> };

export function AppSidebar({ engine, conversations }: Props) {
  const { page, go, mode, openSettings, settingsSection, returnToWorkspace } = useShell();
  const writable = engine === 'ready' || engine === 'no_model';
  return (
    <Sidebar variant="inset">
      {mode.kind === 'settings' ? <>
        <SidebarHeader>
          <SidebarMenuButton onClick={returnToWorkspace}><ArrowLeft /><span>返回 Wivyn</span></SidebarMenuButton>
        </SidebarHeader>
        <SidebarContent className="px-2 pt-5">
          <p className="px-2 pb-3 text-xs text-subtle-foreground">设置</p>
          <SidebarMenu aria-label="设置分类">
            {sections.map(({ id, label, icon: Icon }) => <SidebarMenuItem key={id}><SidebarMenuButton isActive={mode.section === id} onClick={() => settingsSection(id)}><Icon /><span>{label}</span></SidebarMenuButton></SidebarMenuItem>)}
          </SidebarMenu>
        </SidebarContent>
      </> : <>
        <SidebarHeader>
          <div className="flex h-8 items-center gap-1">
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button variant="ghost" size="sm" aria-label="Wivyn 菜单" className="mr-auto gap-1 px-2 font-medium">Wivyn<ChevronDown className="size-3" /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="start"><DropdownMenuItem onSelect={openSettings}><Settings />设置</DropdownMenuItem></DropdownMenuContent>
            </DropdownMenu>
            <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="新建项目对话" disabled={!writable} onClick={() => { go('conversation'); void conversations.startNew(true); }}><FolderPlus /></Button></TooltipTrigger><TooltipContent side="bottom">新建项目对话</TooltipContent></Tooltip>
            <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="新对话" disabled={!writable} onClick={() => { go('conversation'); void conversations.startNew(); }}><SquarePen /></Button></TooltipTrigger><TooltipContent side="bottom">新对话</TooltipContent></Tooltip>
          </div>
          <SidebarMenu><SidebarMenuItem><SidebarMenuButton isActive={page === 'memories'} onClick={() => go('memories')}><Brain /><span>Hiraeth</span></SidebarMenuButton></SidebarMenuItem></SidebarMenu>
        </SidebarHeader>
        <SidebarContent className="pt-16"><ConversationGroups engine={engine} conversations={conversations} /></SidebarContent>
      </>}
    </Sidebar>
  );
}
