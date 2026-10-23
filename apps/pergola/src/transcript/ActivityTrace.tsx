import { motion } from 'motion/react';
import { ChainOfThought, ChainOfThoughtContent, ChainOfThoughtHeader } from '@/components/ui/chain-of-thought';
import { Message, MessageContent } from '@/components/ui/message';
import { Tool } from '@/components/ui/tool';
import type { ActivityState } from './activity-state';

const labels = {
  idle: '工作记录', queued: '等待 Agent', running: 'Agent 正在处理', tools: 'Agent 正在使用工具', retrying: 'Agent 正在重试', failed: '处理失败', cancelled: '已停止',
};

export function ActivityTrace({ activity }: { activity: ActivityState | null }) {
  if (!activity) return null;
  const projection = activity.projection;
  const stale = activity.phase === 'stale';
  if (!projection) return stale ? <p className="text-xs text-subtle-foreground" role="status">工作状态暂时不可用，正在重新连接。</p> : null;
  const visible = projection.tools.length > 0 || projection.status !== 'idle' || stale;
  return (
    <>
      {visible && (
        <ChainOfThought>
          <ChainOfThoughtHeader>{stale ? '工作记录 · 连接已中断' : labels[projection.status]}{projection.tools.length > 0 && ` · ${projection.tools.length} 步`}</ChainOfThoughtHeader>
          <ChainOfThoughtContent>
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.14 }} className="border-l border-border pl-4">
              {stale && <p className="py-2 text-xs text-subtle-foreground">以下为上次观察到的状态，正在重新连接。</p>}
              {projection.tools.length > 0 ? <ol aria-label="工具工作记录">{projection.tools.map(tool => <Tool key={tool.id} tool={tool} />)}</ol> : <p className="py-2 text-xs text-subtle-foreground">暂时没有工具步骤。</p>}
              {projection.windowed && <p className="py-2 text-xs text-subtle-foreground">这里只保留最近的工作记录。</p>}
            </motion.div>
          </ChainOfThoughtContent>
        </ChainOfThought>
      )}
      {projection.provisional && !stale && (
        <Message from="assistant">
          <div className="text-xs text-subtle-foreground">Wivyn · 正在生成，尚未保存</div>
          <MessageContent>{projection.provisional.text}</MessageContent>
          {projection.provisional.truncated && <p className="text-xs text-subtle-foreground">临时内容只显示最近的一部分。</p>}
        </Message>
      )}
    </>
  );
}
