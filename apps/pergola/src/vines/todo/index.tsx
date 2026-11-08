import { ListTodoIcon } from 'lucide-react';
import { TODO_TOOL } from '@wivyn/accord';
import { TraceRow } from '@/trace/TraceRow';
import { toolTone } from '@/trace/ToolTrace';
import type { PergolaVine, ToolCallProps } from '../types';
import { TodoList } from './TodoList';
import { progressOf, todosOf } from './todos';

const titles = { pending: '正在更新任务列表', running: '正在更新任务列表', done: '已更新任务列表', error: '任务列表更新失败' } as const;

/** A `todo_write` call is one quiet row: how far the list is and the step under way. The list itself is pinned above the composer. */
function TodoCall({ item }: ToolCallProps) {
  const todos = todosOf(item);
  const progress = todos && progressOf(todos);
  return (
    <div className="-mx-2.5">
      <TraceRow icon={ListTodoIcon} motion="lift" tone={toolTone(item.status)} title={titles[item.status]}
        description={progress?.current?.content} meta={progress ? `${progress.done}/${progress.total}` : null} />
    </div>
  );
}

export const todoVine: PergolaVine = {
  name: 'todo',
  tools: { [TODO_TOOL]: { Call: TodoCall } },
  composer: [{ id: 'todo', Part: TodoList }],
};
