import { ListChecksIcon } from 'lucide-react';
import { toast } from 'sonner';
import { PLAN_TOOL } from '@wivyn/accord';
import { commandFits } from '@/composer/suggest';
import { ToolTrace } from '@/trace/ToolTrace';
import type { PergolaVine, ToolCallProps } from '../types';
import { noticeOf, planOf } from './plan';
import { PlanItem } from './PlanCard';
import { PlanToggle } from './PlanToggle';
import { planClient } from './client';

/** A `plan_ready` call reads as the plan card; one still streaming, failed or not a plan falls back to the trace row. */
function PlanCall(props: ToolCallProps) {
  const plan = props.item.status === 'error' ? null : planOf(props.item);
  return plan ? <PlanItem {...props} plan={plan} /> : <ToolTrace item={props.item} />;
}

export const planVine: PergolaVine = {
  name: 'plan',
  tools: { [PLAN_TOOL]: { Call: PlanCall } },
  composer: [{ id: 'plan', Part: PlanToggle, place: 'footer' }],
  suggestions: [{
    id: 'plan',
    trigger: '/',
    label: '命令',
    async search({ conversationId, query }) {
      if (!commandFits(query, 'plan', '先规划') || (await planClient.read({ conversationId })).on) return [];
      return [{
        id: 'plan', label: '/plan', detail: '先规划：只看不改，交出计划给你确认', icon: ListChecksIcon,
        run: async () => { await planClient.set({ conversationId, on: true }).catch(error => toast.error(noticeOf(error))); },
      }];
    },
  }],
};
