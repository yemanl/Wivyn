import { useId, useState } from 'react';
import { toast } from 'sonner';
import type { PlanArguments } from '@wivyn/accord';
import { useWorkspace } from '@/app-shell/workspace';
import { Confirmation, ConfirmationAction, ConfirmationActions } from '@/components/ui/confirmation';
import { Markdown } from '@/markdown/Markdown';
import type { ToolCallProps } from '../types';
import { noticeOf, START_MESSAGE, startable } from './plan';
import { usePlan } from './use-plan';
import { planClient } from './client';

/**
 * Wivyn's plan as a card: the plan, its steps, and 执行 while it is the plan the owner can start. 执行 turns planning
 * off, then sends 按计划执行 through the composer. To change the plan, the owner just writes back.
 */
export function PlanCard({ plan, open, starting = false, disabled = false, onStart }: { plan: PlanArguments; open: boolean; starting?: boolean; disabled?: boolean; onStart?: () => void }) {
  const labelId = useId();
  return (
    <Confirmation open={open} aria-labelledby={labelId}>
      <div className="flex items-center gap-2 text-xs">
        <span id={labelId} className="rounded-md bg-highlight px-1.5 py-0.5 font-medium text-highlight-foreground">计划</span>
        {open && <span className="text-waiting">等你确认后开始</span>}
      </div>
      <Markdown text={plan.plan} className="select-text" />
      <ol aria-label="步骤" className="flex flex-col gap-1 border-t border-line-soft pt-3 text-sm">
        {plan.steps.map((step, index) => (
          <li key={`${index}:${step}`} className="flex gap-2.5">
            <span className="w-4 shrink-0 text-right font-mono text-xs leading-5 text-subtle-foreground tabular-nums">{index + 1}</span>
            <span className="min-w-0 text-muted-foreground">{step}</span>
          </li>
        ))}
      </ol>
      <ConfirmationActions className="justify-between">
        <p className="text-xs text-subtle-foreground">要改的话，直接在下面说。</p>
        <ConfirmationAction disabled={disabled || starting} onClick={onStart}>{starting ? '正在开始…' : '执行'}</ConfirmationAction>
      </ConfirmationActions>
    </Confirmation>
  );
}

/** A `plan_ready` call in the transcript, startable while the conversation still plans with it. */
export function PlanItem({ item, conversationId, turn, writable, plan }: ToolCallProps & { plan: PlanArguments }) {
  const { send } = useWorkspace();
  const { state } = usePlan(conversationId);
  const [starting, setStarting] = useState(false);

  async function start() {
    setStarting(true);
    try {
      await planClient.set({ conversationId, on: false });
      await send(conversationId, START_MESSAGE);
    } catch (error) { toast.error(noticeOf(error)); } finally { setStarting(false); }
  }

  return <PlanCard plan={plan} open={startable(state, item, turn)} starting={starting} disabled={!writable} onStart={() => void start()} />;
}
