import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import type { ConversationMetadata } from '@wivyn/contracts';
import { RoutinesView } from '@/routines/RoutinesView';
import { TasksHeader, TasksView } from '@/tasks/TasksView';
import { usePendingProposals } from '@/routines/use-routines';
import { InboxFeed } from './InboxFeed';
import { useInboxView } from './inbox-store';
import type { FeedFilter } from './use-feed';

const filters: { value: FeedFilter; label: string }[] = [
  { value: 'all', label: '全部' }, { value: 'unread', label: '未读' }, { value: 'hidden', label: '已隐藏' },
];

type Props = {
  titles: Map<string, string>;
  conversations: ConversationMetadata[];
  currentConversationId: string | null;
  writable: boolean;
  openConversation: (conversationId: string) => void;
};

/** Inbox: the feed of saved updates, the background tasks, and the Routines that produce many of them. */
export function InboxPage({ titles, conversations, currentConversationId, writable, openConversation }: Props) {
  const { tab, filter, setAside, set } = useInboxView();
  const [pending, reloadPending] = usePendingProposals();
  const waiting = pending.status === 'ready' ? pending.value.filter(view => !setAside.has(view.proposal.proposalId)).length : 0;

  return (
    <Tabs value={tab} onValueChange={value => set({ tab: value as typeof tab })} className="min-h-0 flex-1 gap-0">
      <header className="flex h-11 shrink-0 items-center gap-4 px-5">
        <h1 className="text-sm font-medium">收件箱</h1>
        <TabsList variant="line">
          <TabsTrigger value="feed">动态</TabsTrigger>
          <TabsTrigger value="tasks">任务</TabsTrigger>
          <TabsTrigger value="routines">
            Routines{waiting > 0 && <span className="rounded-sm bg-highlight px-1 text-[11px] text-highlight-foreground tabular-nums" aria-label={`${waiting} 个待确认`}>{waiting}</span>}
          </TabsTrigger>
        </TabsList>
        {tab === 'feed' && (
          <ToggleGroup type="single" size="sm" value={filter} aria-label="筛选" className="ml-auto"
            onValueChange={value => { if (value) set({ filter: value as FeedFilter, openItem: null }); }}>
            {filters.map(f => <ToggleGroupItem key={f.value} value={f.value} className="text-subtle-foreground data-[state=on]:text-foreground">{f.label}</ToggleGroupItem>)}
          </ToggleGroup>
        )}
        {tab === 'tasks' && <TasksHeader conversations={conversations} currentConversationId={currentConversationId} />}
      </header>
      <TabsContent value="feed" className="min-h-0 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-5"><InboxFeed titles={titles} writable={writable} openConversation={openConversation} /></div>
      </TabsContent>
      <TabsContent value="tasks" className="min-h-0 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-5">
          <TasksView conversations={conversations} currentConversationId={currentConversationId} writable={writable} openConversation={openConversation} />
        </div>
      </TabsContent>
      <TabsContent value="routines" data-scroller className="min-h-0 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-5"><RoutinesView pending={pending} reloadPending={reloadPending} titles={titles} writable={writable} /></div>
      </TabsContent>
    </Tabs>
  );
}
