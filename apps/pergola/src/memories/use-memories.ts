import type { MemoryCategory, MemoryRecord } from '@wivyn/accord';
import { toast } from 'sonner';
import { bridge } from '@/lib/bridge';
import { useBridgeRead } from '@/lib/use-bridge-read';
import { createMemoryWrites, type MemoryWrite, type WriteOutcome } from './memory-writes';

const REFRESH_MS = 10_000;
export const SEARCH_LIMIT = 10;

/** Every active memory (at most 256), or up to ten matches for a query. Newest first. */
export function useMemories(query: string, category: MemoryCategory | 'all') {
  return useBridgeRead(async wivyn => {
    const filter = category === 'all' ? {} : { category };
    const records = query
      ? await wivyn.memory.search({ ...filter, query, limit: SEARCH_LIMIT })
      // Search keeps the Engine's relevance order; the full list reads newest first.
      : (await wivyn.memory.list(filter)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return records;
  }, { deps: [query, category], everyMs: REFRESH_MS });
}

export const useAutomaticMemory = () => useBridgeRead(wivyn => wivyn.automaticMemory.status(), { everyMs: REFRESH_MS });

// One window-wide controller, so a retry after the page remounts is still the same request.
const runWrite = createMemoryWrites(() => bridge().memory);

const refusal: Record<string, string> = {
  capacity: '最多保存 256 条记忆，先遗忘一些再添加。',
  invalid_request: 'Heartwood 没有接受这次修改，请检查内容。',
  unknown_conversation: '来源对话已不可用，没有保存。',
};

/** Sends a write. A `lost` write may have landed and can be retried as is; a `refused` one changed nothing. */
export async function writeMemory(write: MemoryWrite): Promise<WriteOutcome | { status: 'lost' | 'refused' }> {
  try {
    return await runWrite(write);
  } catch (error) {
    const known = refusal[error instanceof Error ? error.message : ''];
    toast.error(known ?? '没能确认结果，Heartwood 可能已经收到。再试一次会原样重试，不会重复保存。');
    return { status: known ? 'refused' : 'lost' };
  }
}

/** The saved user message an automatic memory was learned from, read only when the owner asks. */
export async function readSource(source: Extract<MemoryRecord['source'], { kind: 'auto' }>) {
  const { snapshot } = await bridge().getConversation(source.conversationId);
  const request = snapshot.conversationId === source.conversationId
    ? snapshot.requests.find(item => item.requestId === source.requestId)
    : undefined;
  return request?.outcome.status === 'answered' ? request.message : null;
}
