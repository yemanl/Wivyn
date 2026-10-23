import type { Routine, RoutineProposalView, RunNowInput } from '@wivyn/contracts';
import { RunNowInputSchema } from '@wivyn/contracts';
import { CalendarClock, CalendarOff, CalendarX, type LucideIcon, Zap } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ConfirmationCard } from '@/confirmation/ConfirmationCard';
import { fromRoutineProposal, fromRunNow } from '@/confirmation/adapters';
import type { Answer } from '@/confirmation/answer-guard';
import { useInboxView } from '@/inbox/inbox-store';
import { Quote } from '@/inbox/InboxDetail';
import { upcomingTime, relativeTime } from '@/lib/time';
import { useBridgeRead, type BridgeRead } from '@/lib/use-bridge-read';
import { Details } from '@/settings/parts';
import { cn } from '@/lib/utils';
import { RowGroup, WorkRow } from '@/work-row/WorkRow';
import { useRoutineEdit } from './edit-store';
import { RoutineEditor } from './RoutineEditor';
import { RunReceipt } from './RunReceipt';
import { RunNowRecovery } from './RunNowRecovery';
import { budgetText, occurrenceReason, occurrenceStatus, scheduleText } from './describe';
import { describeRunNowError } from './run-now';
import { confirmProposal, controlRoutine, useRoutines } from './use-routines';
import { installReceipt, submitRunNow } from './use-run-now';

const statusIcon: Record<Routine['status'], LucideIcon> = { active: CalendarClock, paused: CalendarOff, ended: CalendarX };
const groups: { status: Routine['status']; label: string }[] = [
  { status: 'active', label: '进行中' }, { status: 'paused', label: '已暂停' }, { status: 'ended', label: '已结束' },
];

type Props = {
  pending: BridgeRead<RoutineProposalView[]>;
  reloadPending: () => void;
  titles: Map<string, string>;
  writable: boolean;
};

/** Proposals waiting for the owner on top, then every saved Routine grouped by status. */
export function RoutinesView({ pending, reloadPending, titles, writable }: Props) {
  const [read, reload] = useRoutines();
  // A failed refresh keeps the last list; only the first read shows its own failure.
  const last = useRef<Routine[] | null>(null);
  if (read.status === 'ready') last.current = read.value;
  const routines = last.current;
  const { setAside, set } = useInboxView();
  const pendingSection = useRef<HTMLElement>(null);
  const proposals = pending.status === 'ready' ? pending.value.filter(view => !setAside.has(view.proposal.proposalId)) : [];
  // A fresh proposal is confirmed on the shared card at the top, so bring it into view.
  const onProposed = () => {
    reloadPending();
    pendingSection.current?.closest<HTMLElement>('[data-scroller]')?.scrollTo({ top: 0, behavior: 'smooth' });
  };

  if (!routines) {
    return read.status === 'failed'
      ? <p className="py-16 text-center text-sm text-subtle-foreground" role="status">暂时读不到 Routines，正在重试。</p>
      : <div className="space-y-2 px-3 pt-6" role="status" aria-label="正在读取 Routines"><Skeleton className="h-3.5 w-1/2" /><Skeleton className="h-3 w-1/3" /></div>;
  }

  return (
    <div className="flex flex-col pb-8">
      {read.status === 'failed' && <p className="px-3 pt-3 text-xs text-waiting" role="status">暂时无法更新，显示的是上次读取的内容。</p>}
      {proposals.length > 0 && (
        <section ref={pendingSection} aria-label="待确认" className="flex flex-col gap-3 pt-5">
          <h2 className="px-3 text-xs font-medium text-subtle-foreground">待确认 <span className="font-normal text-disabled-foreground tabular-nums">{proposals.length}</span></h2>
          {proposals.map(view => (
            <ConfirmationCard
              key={view.proposal.proposalId}
              model={fromRoutineProposal(view, titles.get(view.proposal.conversationId))}
              onAnswer={async answer => {
                if (!writable) throw new Error('runtime_unavailable');
                if (answer === 'deny') { set({ setAside: new Set(setAside).add(view.proposal.proposalId) }); return; }
                try { await confirmProposal(view); reload(); } finally { reloadPending(); }
              }}
            />
          ))}
        </section>
      )}
      {!routines.length && !proposals.length && (
        <p className="py-16 text-center text-sm text-subtle-foreground">还没有 Routine。在对话里请 Wivyn 定期做某件事，它会先发来提案，确认后才会运行。</p>
      )}
      <RunNowRecovery routineNames={new Map(routines.map(routine => [routine.routineId, routine.title]))} titles={titles} writable={writable} />
      {groups.map(({ status, label }) => {
        const items = routines.filter(routine => routine.status === status);
        return items.length > 0 && (
          <RowGroup key={status} label={label} count={items.length}>
            {items.map(routine => <RoutineRow key={routine.routineId} routine={routine} writable={writable} changed={reload} onProposed={onProposed} />)}
          </RowGroup>
        );
      })}
    </div>
  );
}

function RoutineRow({ routine, writable, changed, onProposed }: { routine: Routine; writable: boolean; changed: () => void; onProposed: () => void }) {
  const { openRoutine, set } = useInboxView();
  const open = openRoutine === routine.routineId;
  const next = routine.status === 'active' && routine.nextAt ? `下次 ${upcomingTime(routine.nextAt)}` : null;
  return (
    <WorkRow
      icon={statusIcon[routine.status]}
      iconTone={routine.status === 'active' ? 'text-primary' : undefined}
      title={routine.title}
      line={[scheduleText(routine.schedule), next].filter(Boolean).join(' · ')}
      unread={false}
      open={open}
      reveal
      onOpenChange={value => set({ openRoutine: value ? routine.routineId : null })}
    >
      <RoutineDetail routine={routine} writable={writable} changed={changed} onProposed={onProposed} />
    </WorkRow>
  );
}

function RoutineDetail({ routine, writable, changed, onProposed }: { routine: Routine; writable: boolean; changed: () => void; onProposed: () => void }) {
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<RunNowInput | null>(null);
  const edit = useRoutineEdit();
  if (edit.draft?.routineId === routine.routineId) return <RoutineEditor writable={writable} onProposed={onProposed} />;
  const run = async (control: 'pause' | 'resume' | 'end') => {
    setBusy(true);
    await controlRoutine(control, routine);
    setBusy(false);
    changed();
  };
  const runNow = async (answer: Answer, input: RunNowInput) => {
    if (answer === 'deny') { setDraft(null); return; }
    if (!writable) throw new Error('runtime_unavailable');
    try {
      const acknowledgement = await submitRunNow(input);
      installReceipt(input, acknowledgement, 'replace');
      setDraft(null);
      changed();
      toast.success('已预约这次立即运行，结果以任务为准。');
    } catch (error) {
      // A lost reply keeps the card in its lost phase, where resending is the same request.
      if (error instanceof Error && error.message === 'runtime_unavailable') throw error;
      toast.error(describeRunNowError(error));
      setDraft(null);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <Quote>{routine.content}</Quote>
      <Details rows={[
        ['日程', <>{scheduleText(routine.schedule)}{routine.status === 'active' && routine.nextAt && <span className="text-subtle-foreground"> · 下次 {upcomingTime(routine.nextAt)}</span>}</>],
        ['能力', routine.capabilities.map(c => c.label).join('、') || '不使用额外能力'],
        ['额度', budgetText(routine)],
        ['版本', `第 ${routine.revision} 版`],
      ]} />
      <RecentRuns routine={routine} />
      <RunReceipt routineId={routine.routineId} />
      {routine.status !== 'ended' && (
        <>
          <div className="flex flex-wrap gap-2">
            {routine.status === 'active'
              ? <Button variant="outline" size="sm" disabled={!writable || busy} onClick={() => void run('pause')}>暂停</Button>
              : <Button variant="outline" size="sm" disabled={!writable || busy} onClick={() => void run('resume')}>恢复</Button>}
            {draft
              ? null
              : <Button variant="outline" size="sm" disabled={!writable || busy} onClick={() => setDraft(RunNowInputSchema.parse({
                  routineId: routine.routineId, expectedRevision: routine.revision, requestId: crypto.randomUUID(), conversationId: routine.conversationId,
                }))}><Zap data-icon="inline-start" />立即运行</Button>}
            <Button variant="outline" size="sm" disabled={!writable || busy} onClick={() => edit.open(routine)}>编辑</Button>
            <EndButton disabled={!writable || busy} onEnd={() => void run('end')} />
          </div>
          {draft && (
            <ConfirmationCard key={draft.requestId} model={fromRunNow(draft, routine)} onAnswer={answer => runNow(answer, draft)} />
          )}
        </>
      )}
    </div>
  );
}

/** Ending cannot be undone, so it asks for a second press within a few seconds. */
function EndButton({ disabled, onEnd }: { disabled: boolean; onEnd: () => void }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 4_000);
    return () => clearTimeout(timer);
  }, [armed]);
  return (
    <Button variant={armed ? 'destructive' : 'ghost'} size="sm" disabled={disabled} className={cn(!armed && 'text-subtle-foreground')}
      onClick={() => { if (armed) { setArmed(false); onEnd(); } else setArmed(true); }}>
      {armed ? '再点一次结束（不能恢复）' : '结束'}
    </Button>
  );
}

const RECENT = 5;

/** The latest runs: a reserved run is not a finished task, so each shows its own saved state. */
function RecentRuns({ routine }: { routine: Routine }) {
  const [read] = useBridgeRead(
    wivyn => wivyn.proactive.occurrences({ routineId: routine.routineId, limit: RECENT }),
    { deps: [routine.routineId, routine.revision], everyMs: 10_000 },
  );
  if (read.status !== 'ready') return read.status === 'failed' ? <p className="text-xs text-subtle-foreground">暂时读不到运行记录。</p> : null;
  if (!read.value.items.length) return <p className="text-xs text-subtle-foreground">还没有运行过。</p>;
  return (
    <div className="flex flex-col gap-1">
      <h3 className="text-xs font-medium text-subtle-foreground">最近运行</h3>
      <ul className="flex flex-col gap-0.5 text-xs">
        {read.value.items.map(run => {
          const reason = occurrenceReason[run.reason];
          return (
            <li key={run.occurrenceId} className="flex items-center gap-3 text-muted-foreground">
              <span className="w-20 shrink-0 tabular-nums">{relativeTime(run.scheduledAt)}</span>
              <span className="w-14 shrink-0">{run.kind === 'run_now' ? '立即运行' : '按计划'}</span>
              <span className={cn('min-w-0 truncate', run.status === 'blocked' || run.status === 'missed' ? 'text-waiting' : undefined)}>
                {occurrenceStatus[run.status]}{reason ? `：${reason}` : ''}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
