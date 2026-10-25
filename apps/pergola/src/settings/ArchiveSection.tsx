import { Button } from '@/components/ui/button';
import { homePath } from '@/lib/path';
import type { useConversations } from '@/app-shell/use-conversations';

type Props = { conversations: ReturnType<typeof useConversations>; writable: boolean; openConversation(id: string): void };

export function ArchiveSection({ conversations, writable, openConversation }: Props) {
  const { list, setArchived } = conversations;
  const archived = list.status === 'ready' ? list.value.conversations.filter(item => item.archived) : [];
  return <div className="space-y-6">
    <div><h2 className="text-xl font-medium">已归档对话</h2><p className="mt-3 text-sm text-muted-foreground">恢复后回到原项目或日常分组，保留原来的置顶位置。</p></div>
    {list.status === 'loading' && <p role="status">正在读取归档…</p>}
    {list.status === 'failed' && <p role="status">暂时读不到归档，正在重试。</p>}
    {list.status === 'ready' && !archived.length && <p className="text-sm text-muted-foreground">还没有已归档对话。</p>}
    {archived.map(item => <div key={item.conversationId} className="flex items-center gap-4 border-b py-4">
      <div className="min-w-0 flex-1"><h3 className="truncate text-sm font-medium">{item.title || '新对话'}</h3><p className="mt-1 truncate text-xs text-subtle-foreground">{item.project ? `项目 · ${homePath(item.project.cwd)}` : '日常'}</p></div>
      <Button variant="ghost" size="sm" onClick={() => openConversation(item.conversationId)} aria-label={`查看 ${item.title}`}>查看</Button>
      <Button variant="outline" size="sm" disabled={!writable} onClick={() => void setArchived(item.conversationId, false)} aria-label={`恢复 ${item.title}`}>恢复</Button>
    </div>)}
  </div>;
}
