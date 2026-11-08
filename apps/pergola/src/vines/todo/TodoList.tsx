import { useEffect } from 'react';
import { ChevronDownIcon, CircleCheckIcon, CircleDotIcon, CircleIcon, ListTodoIcon } from 'lucide-react';
import { todo, type Todo } from '@wivyn/accord';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { listen } from '@/lib/bridge';
import { useBridgeRead } from '@/lib/use-bridge-read';
import { cn } from '@/lib/utils';
import type { ComposerPartProps } from '../types';
import { progressOf } from './todos';
import { todoClient } from './client';

const states: Record<Todo['status'], { icon: typeof CircleIcon; label: string; className: string }> = {
  pending: { icon: CircleIcon, label: '待做', className: 'text-subtle-foreground' },
  in_progress: { icon: CircleDotIcon, label: '进行中', className: 'text-petal' },
  completed: { icon: CircleCheckIcon, label: '已完成', className: 'text-success' },
};

/**
 * Wivyn's task list for this conversation, pinned above the composer while any step is left: the count done and the
 * step under way, opening to every step. It reads the list again whenever Wivyn writes it.
 */
export function TodoList({ conversationId }: ComposerPartProps) {
  const [read, reload] = useBridgeRead(() => todoClient.read({ conversationId }), { deps: [conversationId] });
  useEffect(() => listen(todo, 'changed', changed => {
    if (changed.conversationId === conversationId) reload();
  }), [conversationId, reload]);

  if (read.status !== 'ready') return null;
  const { todos } = read.value;
  const { done, total, current } = progressOf(todos);
  if (total === 0 || done === total) return null;
  return (
    <Collapsible defaultOpen className="group/todo mb-2 rounded-2xl border border-border bg-surface">
      <CollapsibleTrigger className="flex h-9 w-full min-w-0 items-center gap-2.5 rounded-2xl px-3.5 text-left text-sm outline-none transition-colors duration-120 hover:bg-well focus-visible:ring-2 focus-visible:ring-ring">
        <ListTodoIcon className="size-[15px] shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="shrink-0">任务</span>
        <span className="shrink-0 font-mono text-xs text-subtle-foreground tabular-nums">{done}/{total}</span>
        <span className="min-w-0 flex-1 truncate text-subtle-foreground group-data-open/todo:invisible">{current?.content}</span>
        <ChevronDownIcon className="size-4 shrink-0 text-subtle-foreground transition-transform duration-240 ease-soft group-data-open/todo:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ol aria-label="任务列表" className="max-h-48 overflow-y-auto border-t border-line-soft px-3.5 py-1.5">
          {todos.map((item, index) => {
            const { icon: Icon, label, className } = states[item.status];
            return (
              <li key={`${index}:${item.content}`} className="flex items-start gap-2.5 py-1 text-sm">
                <Icon className={cn('mt-0.5 size-[15px] shrink-0', className)} aria-hidden="true" />
                <span className="sr-only">{label}：</span>
                <span className={cn('min-w-0', item.status === 'completed' && 'text-subtle-foreground line-through', item.status === 'in_progress' && 'text-foreground')}>{item.content}</span>
              </li>
            );
          })}
        </ol>
      </CollapsibleContent>
    </Collapsible>
  );
}
