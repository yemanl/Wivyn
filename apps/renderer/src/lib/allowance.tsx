import { Input } from '@/components/ui/input';
import { budgetLimits, type Allowance } from './allowance-limits';

export { budgetLimits, toBudget, type Allowance } from './allowance-limits';

/** The execution allowance as one quiet sentence with three inline numbers. */
export function AllowanceFields({ value, onChange }: { value: Allowance; onChange: (patch: Partial<Allowance>) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-2 text-sm text-muted-foreground">
      最多
      <Amount label="模型请求次数" value={value.modelRequests} limit={budgetLimits.modelRequests} onChange={modelRequests => onChange({ modelRequests })} />
      次模型请求 ·
      <Amount label="工具调用次数" value={value.toolCalls} limit={budgetLimits.toolCalls} onChange={toolCalls => onChange({ toolCalls })} />
      次工具调用 ·
      <Amount label="运行时长（分钟）" value={value.minutes} limit={budgetLimits.minutes} onChange={minutes => onChange({ minutes })} />
      分钟
    </div>
  );
}

function Amount({ label, value, limit, onChange }: { label: string; value: number; limit: { min: number; max: number }; onChange: (value: number) => void }) {
  return (
    <Input
      type="number" inputMode="numeric" aria-label={label} min={limit.min} max={limit.max} step={1}
      value={Number.isNaN(value) ? '' : value}
      className="h-7 w-16 bg-background text-center tabular-nums"
      onChange={event => onChange(event.target.value === '' ? Number.NaN : Number(event.target.value))}
    />
  );
}
