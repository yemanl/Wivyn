import { useEffect, useState } from 'react';
import { BotIcon, ChevronDownIcon, TelescopeIcon } from 'lucide-react';
import type { Snapshot, TaskKind } from '@wivyn/accord';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { vines } from '@/lib/bridge';
import { cn } from '@/lib/utils';
import { Markdown } from '@/markdown/Markdown';
import { ShowAll, useClamp } from '@/trace/clamp';
import { describeTool } from '@/trace/describe';
import { ReasoningTrace } from '@/trace/ReasoningTrace';
import { ToolTrace, toolTone } from '@/trace/ToolTrace';
import { Mark, Shimmer, iconMotions } from '@/trace/TraceRow';
import type { ToolCallProps } from '../types';
import { childOf, currentOf, stepsOf, taskOf } from './task';

const kinds: Record<TaskKind, { icon: typeof BotIcon; label: string }> = {
  explore: { icon: TelescopeIcon, label: '探索' },
  general: { icon: BotIcon, label: '执行' },
};

// The subagent's steps stream in at the transcript's working pace.
const POLL_MS = 400;

/** The subagent's conversation, read while its call works and again whenever the card opens. */
function useChild(conversationId: string | undefined, live: boolean, open: boolean) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  useEffect(() => {
    if (!conversationId || !(live || open)) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      try {
        const value = await vines.conversations.snapshot({ conversationId });
        if (alive) setSnapshot(value);
      } catch { /* the next read, or the next opening, tries again */ }
      if (alive && live) timer = setTimeout(() => void read(), POLL_MS);
    };
    void read();
    return () => { alive = false; clearTimeout(timer); };
  }, [conversationId, live, open]);
  return snapshot;
}

/**
 * A `task` call as one card: the subagent's kind and what it does, the step it is on while it works, and, opened, the
 * prompt it was given, its own steps read from its child conversation, and its answer. Like a group of tool calls, it
 * stays open while the subagent works and folds once it is done, unless the owner chose otherwise.
 */
function TaskCall({ item }: ToolCallProps) {
  const task = taskOf(item);
  const child = childOf(item);
  const kind = child?.kind ?? task?.kind ?? 'general';
  const live = item.status === 'running' || item.status === 'pending';
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? live;
  const snapshot = useChild(child?.conversationId, live, open);
  const steps = snapshot ? stepsOf(snapshot.items) : [];
  // Folded, the header says what the subagent is doing; open, its steps do.
  const current = live && !open ? currentOf(steps) : undefined;
  const now = current && describeTool(current);
  const tools = steps.filter(step => step.type === 'tool').length;
  const failed = item.status === 'error';
  const { icon: Icon, label } = kinds[kind];
  const description = task?.description ?? '子 agent';

  return (
    <Collapsible open={open} onOpenChange={setChosen} className="group/task rounded-2xl border border-border bg-surface">
      <CollapsibleTrigger className="group/row flex h-[46px] w-full min-w-0 items-center gap-2.5 rounded-2xl px-3.5 text-left text-sm outline-none transition-colors duration-120 hover:bg-well focus-visible:ring-2 focus-visible:ring-ring">
        <span className="grid size-[22px] shrink-0 place-items-center rounded-lg bg-tint text-highlight-foreground" aria-hidden="true">
          <Icon className={cn('size-3 motion-reduce:animate-none', iconMotions.lift)} strokeWidth={2} />
        </span>
        <span className="shrink-0 rounded-sm bg-tint px-1.5 py-0.5 text-xs text-highlight-foreground">{label}</span>
        <span className={cn('min-w-0 truncate', failed ? 'text-destructive' : 'text-foreground')}>{live ? <Shimmer>{description}</Shimmer> : description}</span>
        {now && <span className="min-w-0 flex-1 truncate text-subtle-foreground">{now.title}{now.description && ` ${now.description}`}</span>}
        <span className="ml-auto flex shrink-0 items-center gap-2 pl-2 font-mono text-xs text-subtle-foreground tabular-nums">
          {tools > 0 && <span>{tools} 个工具</span>}
          <Mark tone={toolTone(item.status)} />
        </span>
        <ChevronDownIcon className="size-4 shrink-0 text-subtle-foreground transition-transform duration-240 ease-soft group-data-open/task:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
      </CollapsibleTrigger>
      {failed && !open && <p className="-mt-1 truncate px-3.5 pb-2 pl-[50px] text-[13px] text-rose-ink">{item.output.split('\n')[0]}</p>}
      <CollapsibleContent className="flex flex-col gap-1 border-t border-line-soft p-1">
        {task && <Prompt text={task.prompt} />}
        {snapshot && (snapshot.items[0]?.seq ?? 0) > 0 && <p className="px-2.5 pt-1 text-xs text-subtle-foreground">只显示了最近的步骤。</p>}
        {steps.map(step => step.type === 'reasoning'
          ? <ReasoningTrace key={step.seq} text={step.text} live={step.live} />
          : <ToolTrace key={step.callId} item={step} />)}
        {!live && item.output && (
          <section aria-label={failed ? '没完成的原因' : '子 agent 的回答'} className="px-2.5 pt-1 pb-2">
            <p className={cn('pb-1 text-xs', failed ? 'text-destructive' : 'text-subtle-foreground')}>{failed ? '没完成' : '回答'}</p>
            {failed
              ? <p className="text-sm text-rose-ink">{item.output}</p>
              : <Markdown text={item.output} className="text-sm" />}
          </section>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

/** The whole task Wivyn wrote for the subagent, which sees nothing else of the conversation. */
function Prompt({ text }: { text: string }) {
  const { shown, hidden, expand } = useClamp(text.split('\n'));
  return (
    <section aria-label="交给子 agent 的任务" className="px-2.5 pt-1.5 pb-1">
      <p className="pb-1 text-xs text-subtle-foreground">任务</p>
      <p className="text-sm leading-[1.7] whitespace-pre-wrap text-muted-foreground">{shown.join('\n')}</p>
      <ShowAll hidden={hidden} onClick={expand} />
    </section>
  );
}

export { TaskCall };
