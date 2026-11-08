import { PLAN_TOOL } from '@wivyn/accord';
import { ToolTrace } from '@/trace/ToolTrace';
import type { PergolaVine, ToolCallProps } from '../types';
import { planOf } from './plan';
import { PlanItem } from './PlanCard';
import { PlanToggle } from './PlanToggle';

/** A `plan_ready` call reads as the plan card; one still streaming, failed or not a plan falls back to the trace row. */
function PlanCall(props: ToolCallProps) {
  const plan = props.item.status === 'error' ? null : planOf(props.item);
  return plan ? <PlanItem {...props} plan={plan} /> : <ToolTrace item={props.item} />;
}

export const planVine: PergolaVine = {
  name: 'plan',
  tools: { [PLAN_TOOL]: { Call: PlanCall } },
  composer: [{ id: 'plan', Part: PlanToggle, place: 'footer' }],
};
