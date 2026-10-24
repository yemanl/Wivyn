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
      {item.coverage && <p className="text-xs text-subtle-foreground">{item.coverage.scope === 'project' ? '所选 Git 项目内观察到的变化，可能包含同期外部修改。' : '已知 write / edit 写入；其他工具可能未包含。'}{item.coverage.skipped > 0 && ` 跳过 ${item.coverage.skipped} 个文件版本。`}</p>}
      {item.incomplete && <p className="text-xs text-subtle-foreground">仅显示已观察到的文本改动。Git 项目记录项目内的变化；非 Git 仅记录已知写入。隐藏、忽略、敏感、二进制、超限及项目外文件可能未包含。</p>}
    </section>
  );
}
