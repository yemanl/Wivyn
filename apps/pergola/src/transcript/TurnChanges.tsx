import { FilePenLineIcon } from 'lucide-react';
import type { TranscriptItem } from '@wivyn/accord';
import { TraceRow } from '@/trace/TraceRow';
import { TraceDiff } from '@/trace/ToolTrace';

export function TurnChanges({ item }: { item: Extract<TranscriptItem, { type: 'changes' }> }) {
  if (item.files.length === 0) return null;

  return (
    <section aria-label="本轮改动" className="space-y-1 pt-1">
      <p className="text-xs text-subtle-foreground">本轮改动 · {item.files.length} 个文件</p>
      {item.files.map(file => (
        <TraceRow key={file.path} icon={FilePenLineIcon} tone="quiet" title="查看 diff" description={file.path} mono>
          <TraceDiff path={file.path} diff={file.diff} />
        </TraceRow>
      ))}
      {item.coverage && item.coverage.skipped > 0 && (
        <p className="text-xs text-subtle-foreground">已跳过 {item.coverage.skipped} 个过大或二进制文件版本。</p>
      )}
      {item.incomplete && (
        <p className="text-xs text-subtle-foreground">仅显示已观察到的文本改动，部分忽略或超限文件未包含。</p>
      )}
    </section>
  );
}
