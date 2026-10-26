import { SparkleIcon } from 'lucide-react';
import { TraceRow } from './TraceRow';

/** Wivyn's thinking, folded to one line. While it is generating, the title shimmers. */
export function ReasoningTrace({ text, live }: { text: string; live: boolean }) {
  return (
    <TraceRow icon={SparkleIcon} motion="beat" tone={live ? 'live' : 'quiet'} title={live ? '斟酌中' : '斟酌过'} description={live ? undefined : text.split('\n')[0]}>
      <p className="max-h-72 overflow-auto pr-2 text-sm leading-[1.7] whitespace-pre-wrap text-subtle-foreground">{text}</p>
    </TraceRow>
  );
}
