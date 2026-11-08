import { ChevronDownIcon } from 'lucide-react';
import { useState } from 'react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { cn } from '@/lib/utils';
import { diffLines, diffOf, type ToolItem } from './describe';
import { Mark, Shimmer, iconMotions } from './TraceRow';
import { describeCall, ToolTrace, toolIcons } from './ToolTrace';

/**
 * Several tool calls in a row, folded into one card: "用了 4 个工具" with a stack of their icons. It stays open
 * while any call works so the owner can watch, and folds once all are done, unless the owner chose otherwise.
 */
export function TraceGroup({ tools }: { tools: ToolItem[] }) {
  const working = tools.find(tool => tool.status === 'running' || tool.status === 'pending');
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? working !== undefined;
  const failed = tools.filter(tool => tool.status === 'error').length;
  const lines = tools.flatMap(tool => tool.contentType === 'diff' && diffOf(tool) ? diffLines(diffOf(tool)!) : []);
  const added = lines.filter(line => line.kind === 'add').length;
  const removed = lines.filter(line => line.kind === 'remove').length;
  const progress = working && `${tools.filter(tool => tool.status === 'done' || tool.status === 'error').length} / ${tools.length}`;
  const now = working && describeCall(working);

  return (
    <Collapsible open={open} onOpenChange={setChosen} className="group/tools rounded-2xl border border-border bg-surface">
      <CollapsibleTrigger className="group/row flex h-[46px] w-full min-w-0 items-center gap-2.5 rounded-2xl px-3.5 text-left text-sm outline-none transition-colors duration-120 hover:bg-well focus-visible:ring-2 focus-visible:ring-ring">
        <span className="flex shrink-0" aria-hidden="true">
          {tools.slice(0, 5).map(tool => {
            const { icon: Icon, motion } = toolIcons[tool.contentType];
            return (
              <span key={tool.callId} className="-mr-1.5 grid size-[22px] place-items-center rounded-lg border-[1.5px] border-surface bg-tint text-highlight-foreground">
                <Icon className={cn('size-3 motion-reduce:animate-none', iconMotions[motion])} strokeWidth={2} />
              </span>
            );
          })}
        </span>
        <span className="ml-2.5 min-w-0 flex-1 truncate text-muted-foreground">
          {now ? <Shimmer>{now.title}{now.description && ` ${now.description}`}</Shimmer> : `用了 ${tools.length} 个工具`}
        </span>
        <span className="flex shrink-0 gap-2 font-mono text-xs text-subtle-foreground tabular-nums">
          {progress || <>
            {failed > 0 && <span className="text-destructive">{failed} 个没成</span>}
            {lines.length > 0 && <span><span className="text-success">+{added}</span> <span className="text-destructive">−{removed}</span></span>}
          </>}
        </span>
        {!working && <Mark tone={failed > 0 ? 'error' : 'done'} />}
        <ChevronDownIcon className="size-4 shrink-0 text-subtle-foreground transition-transform duration-240 ease-soft group-data-open/tools:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col border-t border-line-soft p-1">
        {tools.map(tool => <ToolTrace key={tool.callId} item={tool} />)}
      </CollapsibleContent>
    </Collapsible>
  );
}
