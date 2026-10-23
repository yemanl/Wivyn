import type { ConversationMetadata, ReviewedTaskAdmission, TaskLifecycle, TaskSummary } from '@wivyn/contracts';
import { Archive, ArchiveRestore, Plus } from 'lucide-react';
import { useMemo, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useInboxView } from '@/inbox/inbox-store';
import { relativeTime } from '@/lib/time';
import { RowGroup, WorkRow } from '@/work-row/WorkRow';
import { firstLine, isActive, reasonText, statusOf, waitsOnOwner } from './describe';
import { NewTask } from './NewTask';
import { RetainedConfirmations } from './RetainedConfirmations';
import { TaskDetail } from './TaskDetail';
import { newDraft, useTasksView } from './tasks-store';
import { taskControls, useTasks, type TaskList } from './use-tasks';

type Props = {
  conversations: ConversationMetadata[];
  currentConversationId: string | null;
  writable: boolean;
  openConversation: (conversationId: string) => void;
};

/** Background tasks from every conversation: what waits on the owner, what is running, what has ended. */
export function TasksView({ conversations, currentConversationId, writable, openConversation }: Props) {
  const { archived, draft, review, set } = useTasksView();
  const { openTask, set: setInbox } = useInboxView();
  const ids = useMemo(() => conversations.map(c => c.conversationId), [conversations]);
  const titles = useMemo(() => new Map<string, string>(conversations.map(c => [c.conversationId, c.title])), [conversations]);
  const [read, reload] = useTasks(ids, archived);
  // A failed refresh keeps the last list; only the first read shows its own failure.
  const last = useRef<{ archived: boolean; list: TaskList } | null>(null);
  if (read.status === 'ready') last.current = { archived, list: read.value };
  const list = last.current?.archived === archived ? last.current.list : null;

  const retry = (task: TaskLifecycle) => {
    set({ draft: newDraft(task.task.conversationId, { content: task.task.content, retryOf: task.task.taskId }), review: null, problem: null });
    document.querySelector('[data-tasks-top]')?.scrollIntoView({ block: 'nearest' });
  };
  // A start this window settled itself never shows up as waiting to be checked, even before the next read.
  const settled = useRef(new Set<string>());
  const started = (input: ReviewedTaskAdmission) => {
    settled.current.add(input.requestId);
    if (archived) set({ archived: false });
    setInbox({ openTask: input.taskId });
    reload();
  };
  const hidden = new Set(settled.current);
  if (review) hidden.add(review.requestId);

  const groups: { label: string; items: TaskSummary[] }[] = [{ label: '需要你', items: [] }, { label: '进行中', items: [] }, { label: '已结束', items: [] }];
  for (const task of list?.tasks ?? []) groups[waitsOnOwner(task) ? 0 : isActive(task) ? 1 : 2]!.items.push(task);

  const row = (task: TaskSummary) => {
    const status = statusOf(task);
    const reason = !waitsOnOwner(task) && task.status !== 'completed' ? reasonText[task.reason] : null;
    const origin = titles.get(task.conversationId) ?? null;
    return (
      <WorkRow
        key={task.taskId}
        icon={status.icon}
        iconTone={status.tone}
        title={firstLine(task.preview) || '（没有指令）'}
        line={[reason ? `${status.label}：${reason}` : status.label, origin && `来自「${origin}」`].filter(Boolean).join(' · ')}
        meta={relativeTime(task.settledAt ?? task.createdAt ?? new Date().toISOString())}
        actions={!isActive(task) && !waitsOnOwner(task) && <ArchiveAction task={task} writable={writable} changed={reload} />}
        open={openTask === task.taskId}
        reveal
        onOpenChange={open => setInbox({ openTask: open ? task.taskId : null })}
      >
        <TaskDetail
          summary={task} origin={origin} writable={writable} changed={reload} retry={retry}
          openConversation={origin !== null ? () => openConversation(task.conversationId) : undefined}
        />
      </WorkRow>
    );
  };

  return (
    <div className="flex flex-col pb-8" data-tasks-top>
      {draft && <div className="pt-5"><NewTask conversations={conversations} writable={writable} started={started} /></div>}
      <RetainedConfirmations hide={hidden} titles={titles} writable={writable} changed={reload} />
      {!list ? (
        read.status === 'failed'
          ? <p className="py-16 text-center text-sm text-subtle-foreground" role="status">暂时读不到任务，正在重试。</p>
          : <div className="space-y-2 px-3 pt-6" role="status" aria-label="正在读取任务"><Skeleton className="h-3.5 w-1/2" /><Skeleton className="h-3 w-1/3" /></div>
      ) : (
        <>
          {(read.status === 'failed' || list.incomplete) && <p className="px-3 pt-3 text-xs text-waiting" role="status">有些任务暂时读不到，显示的是上次读取的内容。</p>}
          {!list.tasks.length && !draft && (
            <div className="flex flex-col items-center gap-3 py-16 text-center">
              <p className="max-w-sm text-sm text-subtle-foreground">
                {archived ? '没有归档的任务。' : '还没有后台任务。把一件要花时间的事交给 Wivyn，它会在后台做，做完把结果送到收件箱。'}
              </p>
              {!archived && <Button size="sm" variant="outline" disabled={!currentConversationId && !conversations.length}
                onClick={() => set({ draft: newDraft(currentConversationId ?? conversations[0]?.conversationId ?? ''), review: null, problem: null })}>新任务</Button>}
            </div>
          )}
          {groups.map(group => group.items.length > 0 && (
            <RowGroup key={group.label} label={group.label} count={group.items.length}>{group.items.map(row)}</RowGroup>
          ))}
        </>
      )}
    </div>
  );
}

/** The Tasks tab's header controls: which tasks to list, and starting a new one. */
export function TasksHeader({ currentConversationId, conversations }: Pick<Props, 'currentConversationId' | 'conversations'>) {
  const { archived, draft, set } = useTasksView();
  const usable = conversations.filter(c => !c.archived);
  const origin = usable.some(c => c.conversationId === currentConversationId) ? currentConversationId : usable[0]?.conversationId;
  return (
    <div className="ml-auto flex items-center gap-2">
      <ToggleGroup type="single" size="sm" value={archived ? 'archived' : 'current'} aria-label="显示哪些任务"
        onValueChange={value => { if (value) set({ archived: value === 'archived' }); }}>
        <ToggleGroupItem value="current" className="text-subtle-foreground data-[state=on]:text-foreground">当前</ToggleGroupItem>
        <ToggleGroupItem value="archived" className="text-subtle-foreground data-[state=on]:text-foreground">已归档</ToggleGroupItem>
      </ToggleGroup>
      <Button size="sm" disabled={!!draft || !origin} onClick={() => set({ draft: newDraft(origin!), review: null, problem: null })}>
        <Plus aria-hidden="true" />新任务
      </Button>
    </div>
  );
}

function ArchiveAction({ task, writable, changed }: { task: TaskSummary; writable: boolean; changed: () => void }) {
  const label = task.archived ? '取消归档' : '归档';
  const Icon = task.archived ? ArchiveRestore : Archive;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label={label} disabled={!writable} className="text-subtle-foreground"
          onClick={() => void taskControls.archive({ taskId: task.taskId, conversationId: task.conversationId }, !task.archived).then(changed)}>
          <Icon />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}
