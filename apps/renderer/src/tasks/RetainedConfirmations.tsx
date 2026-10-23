import type { ReviewedTaskAdmission, TaskAdmissionComparison } from '@wivyn/contracts';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { confirmations, useRetainedConfirmations } from './use-tasks';

type Binding = Pick<ReviewedTaskAdmission, 'conversationId' | 'taskId' | 'requestId'>;
type Check =
  | { kind: 'checking' }
  | { kind: 'failed' }
  | { kind: 'known'; input: ReviewedTaskAdmission; disposition: TaskAdmissionComparison['disposition'] };

type Props = {
  /** Request ids not to list: the one on screen in the new-task card, and ones this window just settled. */
  hide: ReadonlySet<string>;
  titles: Map<string, string>;
  writable: boolean;
  changed: () => void;
};

/**
 * Confirmations to start a task whose reply never came back. Each is checked against the Engine,
 * which sends nothing; then the owner decides: started ones are acknowledged, unstarted ones are
 * resent exactly or given up. Nothing here is adopted or resent on its own.
 */
export function RetainedConfirmations({ hide, titles, writable, changed }: Props) {
  const [read, reload] = useRetainedConfirmations();
  const entries = read.status === 'ready' ? read.value.filter(entry => !hide.has(entry.requestId)) : [];
  if (!entries.length) return null;
  return (
    <section aria-label="待核对" className="flex flex-col gap-3 pt-5">
      <h2 className="px-3 text-xs font-medium text-subtle-foreground">待核对 <span className="font-normal text-disabled-foreground tabular-nums">{entries.length}</span></h2>
      {entries.map(entry => (
        <Entry key={entry.requestId} binding={entry} origin={titles.get(entry.conversationId) ?? null} writable={writable}
          settled={() => { reload(); changed(); }} />
      ))}
    </section>
  );
}

function Entry({ binding, origin, writable, settled }: { binding: Binding; origin: string | null; writable: boolean; settled: () => void }) {
  const [check, setCheck] = useState<Check>({ kind: 'checking' });
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setCheck({ kind: 'checking' });
    (async () => {
      const input = await confirmations().read(binding);
      const proof = await confirmations().reconcile(input);
      if (live) setCheck({ kind: 'known', input, disposition: proof.disposition });
    })().catch(() => { if (live) setCheck({ kind: 'failed' }); });
    return () => { live = false; };
  }, [binding.requestId, attempt]);

  const act = async (work: (input: ReviewedTaskAdmission) => Promise<void>, done: string) => {
    if (check.kind !== 'known') return;
    setBusy(true);
    try { await work(check.input); toast.success(done); settled(); }
    catch { toast.error('没能完成，已重新核对。'); setAttempt(n => n + 1); }
    finally { setBusy(false); }
  };

  const status = check.kind === 'checking' ? { text: '正在核对…', tone: 'text-subtle-foreground' }
    : check.kind === 'failed' ? { text: '暂时无法核对，任务是否开始还不知道。', tone: 'text-destructive' }
      : check.disposition === 'matched' ? { text: '核对结果：任务已经开始了。', tone: 'text-success' }
        : { text: '核对结果：任务没有开始。', tone: 'text-waiting' };

  return (
    <div role="group" aria-label="待核对的任务确认" className="flex flex-col gap-3 rounded-xl border bg-card p-4">
      <div className="flex flex-col gap-1">
        <span className="self-start rounded-md bg-highlight px-1.5 py-0.5 text-xs font-medium text-highlight-foreground">任务</span>
        <p className="text-sm font-medium">开始任务时没有收到回复</p>
        <p className="text-xs text-subtle-foreground">{origin ? `在对话「${origin}」下。` : ''}确认已经保存在本机，下面是它的核对结果。</p>
      </div>
      {check.kind === 'known' && (
        <p className="max-h-32 overflow-y-auto rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground break-words whitespace-pre-wrap select-text">{check.input.content}</p>
      )}
      <p role="status" className={cn('text-sm', status.tone)}>{status.text}</p>
      <div className="flex gap-2">
        {check.kind === 'failed' && <Button size="sm" variant="outline" onClick={() => setAttempt(n => n + 1)}>再核对一次</Button>}
        {check.kind === 'known' && check.disposition === 'matched' && (
          <Button size="sm" disabled={!writable || busy}
            onClick={() => void act(input => confirmations().acknowledge({ input, disposition: 'matched' }), '已记下。任务在列表里。')}>
            知道了
          </Button>
        )}
        {check.kind === 'known' && check.disposition === 'absent' && (
          <>
            <Button size="sm" disabled={!writable || busy} onClick={() => void act(async input => {
              await confirmations().retry(input);
              const proof = await confirmations().reconcile(input);
              if (proof.disposition === 'matched') await confirmations().acknowledge(proof);
            }, '已原样重新提交，任务开始了。')}>
              原样重试
            </Button>
            <Button size="sm" variant="ghost" className="text-subtle-foreground" disabled={!writable || busy}
              onClick={() => void act(input => confirmations().release(input), '已放弃这次确认。')}>
              放弃这次
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
