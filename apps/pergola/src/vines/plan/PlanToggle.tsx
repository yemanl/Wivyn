import { useState } from 'react';
import { ListChecksIcon } from 'lucide-react';
import { toast } from 'sonner';
import { useTurnState } from '@/composer/use-turn-state';
import { InputGroupButton } from '@/components/ui/input-group';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import type { ComposerPartProps } from '../types';
import { noticeOf } from './plan';
import { usePlan } from './use-plan';
import { planClient } from './client';

/**
 * 先规划, beside the model in the composer: while it is on, Wivyn only looks and hands in a plan for the owner to start.
 * It switches between turns only.
 */
export function PlanToggle({ conversationId, disabled }: ComposerPartProps) {
  const { state, replace } = usePlan(conversationId);
  const { active } = useTurnState(conversationId);
  const [saving, setSaving] = useState(false);
  if (!state) return null;
  const { on } = state;

  async function toggle() {
    setSaving(true);
    try { replace(await planClient.set({ conversationId, on: !on })); }
    catch (error) { toast.error(noticeOf(error)); }
    finally { setSaving(false); }
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <InputGroupButton size="sm" variant="ghost" aria-pressed={on} disabled={disabled || active || saving} onClick={() => void toggle()}
          className={cn('h-[30px] rounded-lg px-2.5 text-[13px]', on ? 'bg-tint text-highlight-foreground hover:bg-highlight' : 'text-muted-foreground')}>
          <ListChecksIcon className="group-hover/button:animate-icon-lift motion-reduce:animate-none" aria-hidden="true" />
          <span>先规划</span>
        </InputGroupButton>
      </TooltipTrigger>
      <TooltipContent side="top">{on ? '规划中：Wivyn 只看不改，交出计划后由你开始' : '先规划：Wivyn 只看不改，先交出计划给你确认'}</TooltipContent>
    </Tooltip>
  );
}
