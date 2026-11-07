import { cn } from '@/lib/utils';
import type { Tone } from './describe';

const toneColor: Record<Tone, string> = {
  success: 'bg-success', waiting: 'bg-waiting', risk: 'bg-destructive', quiet: 'bg-disabled-foreground', live: 'bg-live',
};

/** A state dot. It never carries meaning alone: a label always sits next to it. */
export function Dot({ tone, className }: { tone: Tone; className?: string }) {
  return <span aria-hidden="true" className={cn('inline-block size-1.5 shrink-0 rounded-full', toneColor[tone], className)} />;
}
