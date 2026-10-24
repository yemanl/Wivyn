import { FilePenLineIcon } from 'lucide-react';
import type { TranscriptItem } from '@wivyn/accord';
import { TraceRow } from '@/trace/TraceRow';
import { TraceDiff } from '@/trace/ToolTrace';

export function TurnChanges({ item }: { item: Extract<TranscriptItem, { type: 'changes' }> }) {
  return (
    <section aria-label="本轮改动" className="space-y-1">
      <p className="text-xs text-subtle-foreground">本轮改动 · {item.files.length} 个文件</p>
      {item.files.map(file => (
        <TraceRow key={file.path} icon={FilePenLineIcon} tone="quiet" title="查看 diff" description={file.path} mono>
          <TraceDiff path={file.path} diff={file.diff} />
        </TraceRow>
      ))}
      {item.incomplete && <p className="text-xs text-subtle-foreground">仅汇总已记录的 write / edit 文本改动。Shell、其他工具、失败、记录不连续或超限的操作可能未包含。</p>}
    </section>
  );
}
