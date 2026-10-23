import { SparkleIcon } from 'lucide-react';
import { TraceRow } from './TraceRow';

/** Wivyn's thinking, folded to one line. While it is generating, the title shimmers (prompt-kit Text shimmer). */
export function ReasoningTrace({ text, live }: { text: string; live: boolean }) {
  const title = live
    ? <span className="animate-shimmer bg-[linear-gradient(90deg,var(--ink-3)_35%,var(--wisteria)_50%,var(--ink-3)_65%)] bg-size-[200%_100%] bg-clip-text text-transparent motion-reduce:animate-none">正在思考</span>
    : '已思考';
  return (
    <TraceRow icon={SparkleIcon} tone="quiet" title={title} description={live ? undefined : text.split('\n')[0]}>
      <p className="max-h-72 overflow-auto pr-2 text-sm leading-6 whitespace-pre-wrap text-muted-foreground">{text}</p>
    </TraceRow>
  );
}
