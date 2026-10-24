import { CloudOffIcon, HourglassIcon, RotateCwIcon, WrenchIcon } from 'lucide-react';
import type { ActivityTool } from '@wivyn/accord';
import { Message, MessageContent } from '@/components/ui/message';
import { TraceRow, type TraceTone } from '@/trace/TraceRow';
import type { ActivityState } from './activity-state';

const tools = {
  pending: { title: '准备调用', tone: 'waiting' }, running: { title: '正在调用', tone: 'live' }, completed: { title: '已调用', tone: 'quiet' },
  failed: { title: '调用失败', tone: 'error' }, unavailable: { title: '无法调用', tone: 'quiet' },
} as const satisfies Record<ActivityTool['status'], { title: string; tone: TraceTone }>;

/**
 * Live work from an activity stream, as trace rows: queued, retrying and reconnecting states, the public tool steps
 * and the provisional answer. A conversation passes `stateOnly`: its transcript items already carry each tool with
 * arguments and output and the live answer itself, while the stream only knows tool names and a clipped text.
 */
export function LiveActivity({ activity, stateOnly = false }: { activity: ActivityState | null; stateOnly?: boolean }) {
  if (!activity) return null;
  const { projection } = activity;
  const stale = activity.phase === 'stale';
  // A stale stream keeps the last observed steps (its provisional text is already dropped) under a reconnect row.
  const reconnecting = <TraceRow icon={CloudOffIcon} tone="waiting" title="工作状态暂时不可用" description="正在重新连接" />;
  if (!projection) return stale ? reconnecting : null;
  return (
    <>
      {stale && reconnecting}
      {!stale && projection.status === 'queued' && <TraceRow icon={HourglassIcon} tone="waiting" title="等待 Agent" />}
      {!stale && projection.status === 'retrying' && <TraceRow icon={RotateCwIcon} tone="live" title="正在重试" />}
      {!stateOnly && projection.tools.length > 0 && (
        <div className="-mx-2 flex flex-col" aria-label="工具工作记录">
          {projection.tools.map(tool => <TraceRow key={tool.id} icon={WrenchIcon} tone={tools[tool.status].tone} title={tools[tool.status].title} description={tool.name} mono />)}
          {projection.windowed && <p className="px-2 py-1 text-xs text-subtle-foreground">这里只保留最近的工作记录。</p>}
        </div>
      )}
      {!stateOnly && projection.provisional && (
        <Message from="assistant">
          <div className="text-xs text-subtle-foreground">Wivyn · 正在生成，尚未保存</div>
          <MessageContent>{projection.provisional.text}</MessageContent>
          {projection.provisional.truncated && <p className="text-xs text-subtle-foreground">临时内容只显示最近的一部分。</p>}
        </Message>
      )}
    </>
  );
}
