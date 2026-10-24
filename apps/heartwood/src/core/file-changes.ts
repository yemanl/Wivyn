import { z } from 'zod';

export const CAPTURE_LIMIT = 16_384;
const Snapshot = z.string().max(CAPTURE_LIMIT).nullable();
export const FileChangeCapture = z.strictObject({
  path: z.string().min(1).max(4096), before: Snapshot, after: Snapshot,
});
export type FileChangeCapture = z.infer<typeof FileChangeCapture>;

export function fileDiff(before: string | null, after: string | null) {
  const oldLines = before === null ? [] : before.split('\n');
  const newLines = after === null ? [] : after.split('\n');
  let start = 0;
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) start++;
  let end = 0;
  while (end < oldLines.length - start && end < newLines.length - start && oldLines[oldLines.length - end - 1] === newLines[newLines.length - end - 1]) end++;
  return [
    ...(start > 0 ? ['...'] : []),
    ...oldLines.slice(start, oldLines.length - end).map((line, index) => `-${start + index + 1} ${line}`),
    ...newLines.slice(start, newLines.length - end).map((line, index) => `+${start + index + 1} ${line}`),
    ...(end > 0 ? ['...'] : []),
  ].join('\n');
}
