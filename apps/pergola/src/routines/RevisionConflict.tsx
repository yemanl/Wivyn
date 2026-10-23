import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Quote } from '@/inbox/InboxDetail';
import { useBridgeRead } from '@/lib/use-bridge-read';
import { Details } from '@/settings/parts';
import { budgetText, routineStatus, scheduleText } from './describe';
import type { RoutineEditDraft } from './routine-edit';

type Props = {
  draft: RoutineEditDraft;
  /** Continues the retained edit against the revision now saved in the Engine. */
  onAdopt: (expectedRevision: number) => void;
  onCancel: () => void;
};

/**
 * The saved plan changed elsewhere, so the proposal was refused. The owner sees the exact plan that
 * is saved now, and either gives the modification up or aims the retained edits at the new revision.
 */
export function RevisionConflict({ draft, onAdopt, onCancel }: Props) {
  const [read, reload] = useBridgeRead(wivyn => wivyn.proactive.routine({ routineId: draft.routineId }), { deps: [draft.routineId] });
  const current = read.status === 'ready' ? read.value : null;
  const adoptable = current !== null && current.status !== 'ended' && current.revision > draft.expectedRevision;
  return (
    <section aria-label="版本冲突" className="flex flex-col gap-3 rounded-lg bg-muted px-3 py-3">
      <div className="flex flex-col gap-0.5">
        <h3 className="text-sm font-medium">这个 Routine 刚在别处被修改过</h3>
        <p className="text-xs text-muted-foreground">它已不是你开始修改时的第 {draft.expectedRevision} 版，这份修改没有提交，内容都还保留着。</p>
      </div>
      <p role="status" className="sr-only">{read.status === 'loading' ? '正在读取更新后的计划' : read.status === 'failed' ? '读不到更新后的计划' : '已读到更新后的计划'}</p>
      {read.status === 'loading' && <div className="flex flex-col gap-2"><Skeleton className="h-10 w-full" /><Skeleton className="h-3 w-2/3" /></div>}
      {read.status === 'failed' && (
        <p className="text-xs text-waiting">暂时读不到更新后的计划。
          <Button type="button" variant="link" size="xs" className="h-auto px-0" onClick={reload}>重试</Button>
        </p>
      )}
      {current && (
        <div className="flex flex-col gap-2">
          <p className="text-xs font-medium text-subtle-foreground">现在保存的计划</p>
          <Quote>{current.content}</Quote>
          <Details rows={[
            ['状态', routineStatus[current.status].label],
            ['日程', scheduleText(current.schedule)],
            ['能力', current.capabilities.map(c => c.label).join('、') || '不使用额外能力'],
            ['额度', budgetText(current)],
            ['版本', `第 ${current.revision} 版`],
          ]} />
        </div>
      )}
      {current?.status === 'ended'
        ? <p className="text-xs text-muted-foreground">这个 Routine 已经结束，不能再修改，可以取消这份修改。</p>
        : <p className="text-xs text-muted-foreground">基于新版准备后，会保留你的全部修改，再生成新的预览；确认后才会替换当前计划。</p>}
      <div className="flex gap-2">
        <Button type="button" size="sm" disabled={!adoptable} onClick={() => current && onAdopt(current.revision)}>基于新版准备修改</Button>
        <Button type="button" variant="ghost" size="sm" className="text-subtle-foreground" onClick={onCancel}>取消修改</Button>
      </div>
    </section>
  );
}
