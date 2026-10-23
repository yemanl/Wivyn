import { CheckIcon, CircleIcon, MinusIcon, WrenchIcon, XIcon } from 'lucide-react';
import type { ActivityTool } from '@wivyn/contracts';
import { cn } from '@/lib/utils';

const states = {
  pending: { label: '等待中', Icon: CircleIcon, color: 'text-waiting' },
  running: { label: '进行中', Icon: WrenchIcon, color: 'text-live' },
  completed: { label: '已完成', Icon: CheckIcon, color: 'text-subtle-foreground' },
  failed: { label: '失败', Icon: XIcon, color: 'text-destructive' },
  unavailable: { label: '不可用', Icon: MinusIcon, color: 'text-subtle-foreground' },
} satisfies Record<ActivityTool['status'], { label: string; Icon: typeof CircleIcon; color: string }>;

export function Tool({ tool }: { tool: ActivityTool }) {
  const { label, Icon, color } = states[tool.status];
  return (
    <li className="flex min-w-0 items-center gap-2.5 py-2 text-xs">
      <Icon className={cn('size-3.5 shrink-0', color)} aria-hidden="true" />
      <span className="min-w-0 flex-1 break-words font-mono text-muted-foreground">{tool.name}</span>
      <span className={cn('shrink-0', color)}>{label}</span>
    </li>
  );
}
