import type { InboxItem } from '@wivyn/contracts';
import { CalendarClock, CalendarPlus, Check, CircleCheck, CircleDot, Eye, EyeOff, FileCheck, TriangleAlert, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { isToday, relativeTime } from '@/lib/time';
import { useTasksView } from '@/tasks/tasks-store';
import { RowGroup, WorkRow } from '@/work-row/WorkRow';
import { kindLabel, needsYou } from './describe';
import { InboxDetail } from './InboxDetail';
import { useInboxView } from './inbox-store';
import { useFeed, type FeedFilter } from './use-feed';

const icons: Record<InboxItem['target']['kind'], { icon: LucideIcon; tone?: string }> = {
  result: { icon: CircleCheck, tone: 'text-success' },
  attention: { icon: TriangleAlert, tone: 'text-destructive' },
  action_approval: { icon: FileCheck, tone: 'text-primary' },
  routine_proposal: { icon: CalendarPlus, tone: 'text-primary' },
  routine: { icon: CalendarClock },
};

const empty: Record<FeedFilter, string> = {
  all: '还没有动态。后台任务的结果、Routine 的提案和需要你处理的事会出现在这里。',
  unread: '没有未读的动态。',
  hidden: '没有隐藏的动态。',
};

type Props = {
  titles: Map<string, string>;
  writable: boolean;
  openConversation: (conversationId: string) => void;
};

/** Saved updates in three groups: what still waits on the owner, today, and earlier. */
export function InboxFeed({ titles, writable, openConversation }: Props) {
  const { filter, openItem, setAside, set } = useInboxView();
  const { feed, views, loadMore, decide, redescribe } = useFeed(filter, openItem);

  if (feed.status === 'loading') return <FeedSkeleton />;
  if (feed.status === 'failed') return <p className="py-16 text-center text-sm text-subtle-foreground" role="status">暂时读不到收件箱，正在重试。</p>;

  const groups: { label: string; items: InboxItem[] }[] = [
    { label: '需要你', items: [] }, { label: '今天', items: [] }, { label: '更早', items: [] },
  ];
  for (const item of feed.items) groups[needsYou(item, views.get(item.itemId), setAside) ? 0 : isToday(item.createdAt) ? 1 : 2]!.items.push(item);

  const row = (item: InboxItem) => {
    const view = views.get(item.itemId);
    const { icon, tone } = icons[item.target.kind];
    const origin = titles.get(item.conversationId) ?? null;
    return (
      <WorkRow
        key={item.itemId}
        icon={icon}
        iconTone={tone}
        title={view?.title ?? null}
        line={view ? `${kindLabel[item.target.kind]} · ${view.line}` : kindLabel[item.target.kind]}
        meta={relativeTime(item.createdAt)}
        unread={!item.read}
        actions={<RowActions item={item} writable={writable} decide={decide} />}
        open={openItem === item.itemId}
        onOpenChange={open => set({ openItem: open ? item.itemId : null })}
      >
        <InboxDetail
          item={item}
          view={view}
          origin={origin}
          writable={writable}
          actions={{
            openConversation: origin !== null ? () => openConversation(item.conversationId) : undefined,
            showRoutine: routineId => set({ tab: 'routines', openRoutine: routineId }),
            showTask: taskId => { useTasksView.getState().set({ archived: false }); set({ tab: 'tasks', openTask: taskId }); },
            setAside: async () => {
              if (!(await decide(item, { read: true, hidden: true }))) throw new Error('runtime_unavailable');
              const view = views.get(item.itemId);
              set({ openItem: null, ...(view?.detail.kind === 'routine_proposal' && { setAside: new Set(setAside).add(view.detail.view.proposal.proposalId) }) });
            },
            // Answering the proposal is the owner acting on this update, so it counts as read.
            confirmed: () => { if (!item.read) void decide(item, { read: true }); },
            retry: () => redescribe(item),
          }}
        />
      </WorkRow>
    );
  };

  return (
    <div className="flex flex-col pb-8">
      {feed.stale && <p className="px-3 pt-3 text-xs text-waiting" role="status">暂时无法更新，显示的是上次读取的内容。</p>}
      {!feed.items.length && !feed.next && <p className="py-16 text-center text-sm text-subtle-foreground">{empty[filter]}</p>}
      {groups.map(group => group.items.length > 0 && (
        <RowGroup key={group.label} label={group.label} count={group.label === '需要你' ? group.items.length : undefined}>
          {group.items.map(row)}
        </RowGroup>
      ))}
      {feed.next && (
        <Button variant="ghost" size="sm" className="mt-3 self-center text-subtle-foreground" onClick={() => void loadMore()}>
          {feed.items.length ? '更早的动态' : '这一页没有符合的动态，继续往前找'}
        </Button>
      )}
    </div>
  );
}

function RowActions({ item, writable, decide }: { item: InboxItem; writable: boolean; decide: ReturnType<typeof useFeed>['decide'] }) {
  return (
    <>
      <IconAction label={item.read ? '标为未读' : '标为已读'} icon={item.read ? CircleDot : Check} disabled={!writable} onClick={() => void decide(item, { read: !item.read })} />
      <IconAction label={item.hidden ? '取消隐藏' : '隐藏'} icon={item.hidden ? Eye : EyeOff} disabled={!writable} onClick={() => void decide(item, { hidden: !item.hidden })} />
    </>
  );
}

function IconAction({ label, icon: Icon, disabled, onClick }: { label: string; icon: LucideIcon; disabled: boolean; onClick: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label={label} disabled={disabled} className="text-subtle-foreground" onClick={onClick}><Icon /></Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

function FeedSkeleton() {
  return (
    <div className="flex flex-col gap-4 px-3 pt-6" role="status" aria-label="正在读取收件箱">
      {[0, 1, 2].map(i => <div key={i} className="flex gap-3"><Skeleton className="size-4" /><div className="flex-1 space-y-1.5"><Skeleton className="h-3.5 w-1/2" /><Skeleton className="h-3 w-1/3" /></div></div>)}
    </div>
  );
}

