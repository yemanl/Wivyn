import type { Occurrence, RunNowEntry, RunNowInput } from '@wivyn/contracts';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useInboxView } from '@/inbox/inbox-store';
import { relativeTime } from '@/lib/time';
import { cn } from '@/lib/utils';
import { installReceipt, runNowCustody, useRetainedRunNows } from './use-run-now';

type Check =
  | { kind: 'checking' }
  | { kind: 'failed'; message: string }
  | { kind: 'known'; input: RunNowInput; disposition: 'accepted'; acknowledgement: Occurrence }
  | { kind: 'known'; input: RunNowInput; disposition: 'absent' };

type Known = Extract<Check, { kind: 'known' }>;

type Props = {
  routineNames: Map<string, string>;
  titles: Map<string, string>;
  writable: boolean;
};

const checkFailure = (error: unknown): string =>
  error instanceof Error && error.message === 'run_now_uncertain'
    ? '本地记录不确定，重启 Wivyn 后再核对。'
    : '暂时无法核对，这次请求是否运行过还不知道。';

/**
 * Run now requests whose reply never came back, or that outlived a quit. Each is compared against
 * the Engine, which sends nothing; then the owner decides: reserved ones are acknowledged,
 * unstarted ones are retried exactly or released. Nothing here is adopted or resent on its own.
 */
export function RunNowRecovery({ routineNames, titles, writable }: Props) {
  const [read, reload] = useRetainedRunNows();
  const entries = read.status === 'ready' ? read.value : [];
  if (!entries.length) return null;
  return (
    <section aria-label="待核对的立即运行" className="flex flex-col gap-3 pt-5">
      <h2 className="px-3 text-xs font-medium text-subtle-foreground">
        待核对的立即运行 <span className="font-normal text-disabled-foreground tabular-nums">{entries.length}</span>
      </h2>
      {entries.map(entry => (
        <Entry key={entry.input.requestId} entry={entry} routineName={routineNames.get(entry.input.routineId) ?? null}
          origin={titles.get(entry.input.conversationId) ?? null} writable={writable} settled={reload} />
      ))}
    </section>
  );
}

function Entry({ entry, routineName, origin, writable, settled }:
  { entry: RunNowEntry; routineName: string | null; origin: string | null; writable: boolean; settled: () => void }) {
  const [check, setCheck] = useState<Check>({ kind: 'checking' });
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setCheck({ kind: 'checking' });
    (async () => {
      const custody = runNowCustody();
      const saved = await custody.read(entry.input);
      const proof = await custody.reconcile(saved.input);
      if (live && proof.disposition === 'accepted') {
        setCheck({ kind: 'known', input: saved.input, disposition: 'accepted', acknowledgement: proof.acknowledgement });
      } else if (live) setCheck({ kind: 'known', input: saved.input, disposition: 'absent' });
    })().catch(error => { if (live) setCheck({ kind: 'failed', message: checkFailure(error) }); });
    return () => { live = false; };
  }, [entry.input.requestId, attempt]);

  const act = async <T,>(known: T, work: (known: T) => Promise<void>, done: string) => {
    setBusy(true);
    try { await work(known); toast.success(done); settled(); }
    catch { toast.error('没能完成，已重新核对。'); setAttempt(n => n + 1); }
    finally { setBusy(false); }
  };

  const status = check.kind === 'checking' ? { text: '正在核对…', tone: 'text-subtle-foreground' }
    : check.kind === 'failed' ? { text: check.message, tone: 'text-destructive' }
      : check.disposition === 'accepted'
        ? { text: '核对结果：这次运行已预约。已预约不等于任务成功，结果以任务为准。', tone: 'text-success' }
        : { text: '核对结果：这次请求没有运行。', tone: 'text-waiting' };

  return (
    <div role="group" aria-label="待核对的立即运行请求" className="flex flex-col gap-3 rounded-xl border bg-card p-4">
      <div className="flex flex-col gap-1">
        <span className="self-start rounded-md bg-highlight px-1.5 py-0.5 text-xs font-medium text-highlight-foreground">立即运行</span>
        <p className="text-sm font-medium">立即运行时没有收到回复</p>
        <p className="text-xs text-subtle-foreground">
          {routineName ? `${routineName} · ` : ''}第 {entry.input.expectedRevision} 版 · {relativeTime(entry.capturedAt)}保存
          {origin ? ` · 在对话「${origin}」下` : ''}。请求已保存在本机，下面是它的核对结果。
        </p>
      </div>
      <p role="status" className={cn('text-sm', status.tone)}>{status.text}</p>
      <div className="flex gap-2">
        {check.kind === 'failed' && <Button size="sm" variant="outline" onClick={() => setAttempt(n => n + 1)}>再核对一次</Button>}
        {check.kind === 'known' && check.disposition === 'accepted' && (
          <>
            <Button size="sm" disabled={!writable || busy} onClick={() => void act(check, known =>
              runNowCustody().acknowledge({ input: known.input, disposition: 'accepted', acknowledgement: known.acknowledgement }),
              '已记下。保留的请求已清理。',
            )}>知道了</Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => {
              installReceipt(check.input, check.acknowledgement, 'replace');
              useInboxView.getState().set({ tab: 'routines', openRoutine: check.input.routineId });
            }}>打开回执</Button>
          </>
        )}
        {check.kind === 'known' && check.disposition === 'absent' && (
          <>
            <Button size="sm" disabled={!writable || busy} onClick={() => void act(check, async known => {
              const proof = await runNowCustody().retry(known.input);
              if (proof.disposition !== 'accepted') throw new Error('runtime_unavailable');
              installReceipt(known.input, proof.acknowledgement, 'auto');
              await runNowCustody().acknowledge(proof);
            }, '已原样重新提交，这次运行已预约。')}>原样重试</Button>
            <Button size="sm" variant="ghost" className="text-subtle-foreground" disabled={!writable || busy}
              onClick={() => void act(check, known => runNowCustody().release(known.input), '已放弃这次请求。')}>
              放弃这次
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
