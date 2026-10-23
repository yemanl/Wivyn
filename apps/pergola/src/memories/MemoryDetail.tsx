import type { MemoryRecord } from '@wivyn/accord';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ConfirmationCard } from '@/confirmation/ConfirmationCard';
import type { ConfirmationModel } from '@/confirmation/model';
import { Quote } from '@/inbox/InboxDetail';
import { relativeTime } from '@/lib/time';
import { authorityText, scopeText } from './describe';
import { editDraft, useMemoriesView } from './memories-store';
import { readSource, writeMemory } from './use-memories';

type Props = {
  record: MemoryRecord;
  writable: boolean;
  titles: Map<string, string>;
  openConversation: (conversationId: string) => void;
  changed: () => void;
};

/** The open memory: its full text, who maintains it, where it came from, and edit and forget. */
export function MemoryDetail({ record, writable, titles, openConversation, changed }: Props) {
  const { draft, set } = useMemoriesView();
  const [forgetting, setForgetting] = useState(false);
  const origin = record.source.conversationId;
  const originTitle = origin ? titles.get(origin) : undefined;

  return (
    <div className="flex flex-col gap-3">
      <Quote>{record.text}</Quote>
      <p className="text-xs text-subtle-foreground">
        {[authorityText(record), `用于${scopeText(record.scope)}`, `第 ${record.revision} 版`, `记于 ${relativeTime(record.createdAt)}`,
          record.updatedAt !== record.createdAt && `更新于 ${relativeTime(record.updatedAt)}`].filter(Boolean).join(' · ')}
      </p>
      {record.source.kind === 'auto' ? <AutoSource record={record} originTitle={originTitle} /> : origin && (
        <p className="text-xs text-subtle-foreground">在「{originTitle ?? '一个对话'}」里写下</p>
      )}
      {forgetting ? (
        <ConfirmationCard
          key={`${record.id}/${record.revision}`}
          model={forgetModel(record)}
          onAnswer={async answer => {
            if (answer === 'deny') { setForgetting(false); return; }
            if (!writable) throw new Error('runtime_unavailable');
            const outcome = await writeMemory({ kind: 'remove', input: { id: record.id, expectedRevision: record.revision } });
            // Lost: the card keeps only the same answer, so the retry is the same request.
            if (outcome.status === 'lost') throw new Error('runtime_unavailable');
            if (outcome.status === 'removed') toast.success('已遗忘。');
            if (outcome.status === 'conflict') toast.error('这条记忆刚被修改过，已刷新，请再看一眼。');
            setForgetting(false);
            changed();
          }}
        />
      ) : (
        <div className="flex gap-2">
          {origin && originTitle && <Button variant="outline" size="sm" onClick={() => openConversation(origin)}>打开对话</Button>}
          <Button variant="outline" size="sm" disabled={!writable || draft !== null} onClick={() => set({ draft: editDraft(record) })}>编辑</Button>
          <Button variant="ghost" size="sm" className="text-subtle-foreground" disabled={!writable || draft !== null} onClick={() => setForgetting(true)}>遗忘</Button>
        </div>
      )}
    </div>
  );
}

const forgetModel = (record: MemoryRecord): ConfirmationModel => ({
  source: 'Hiraeth',
  title: '遗忘这条记忆',
  summary: record.text,
  effects: [{ sign: '−', text: '从记忆中移除，Wivyn 以后不再用到它' }, { sign: '−', text: '以后不会再自动学回这条内容' }],
  terms: ['不会抹去旧对话、数据库历史和备份；已经发给模型服务的内容也收不回。'],
  expiresAt: null,
  irreversible: true,
  approveLabel: '长按遗忘',
  denyLabel: '取消',
  status: 'pending',
});

type SourceRead = { status: 'idle' | 'loading' | 'failed' } | { status: 'ready'; message: string | null };

/**
 * A learned memory's evidence: the saved user message it came from, read only when asked.
 * It shows what the owner said then, not proof that the memory is right.
 */
function AutoSource({ record, originTitle }: { record: MemoryRecord; originTitle: string | undefined }) {
  const [read, setRead] = useState<SourceRead>({ status: 'idle' });
  if (record.source.kind !== 'auto') return null;
  const source = record.source;
  const load = async () => {
    setRead({ status: 'loading' });
    try { setRead({ status: 'ready', message: await readSource(source) }); } catch { setRead({ status: 'failed' }); }
  };
  return (
    <div className="flex flex-col gap-1.5 text-xs text-subtle-foreground">
      <p className="flex items-center gap-2">
        <span>从「{originTitle ?? '一个对话'}」学到 · 证据 <span className="font-mono" title={source.evidenceHash}>{source.evidenceHash.slice(0, 12)}</span></span>
        {read.status !== 'ready' && (
          <Button variant="link" size="xs" className="h-auto px-0 text-xs" disabled={read.status === 'loading'} onClick={() => void load()}>
            {read.status === 'failed' ? '没读到，重试' : '看你当时说的话'}
          </Button>
        )}
      </p>
      {read.status === 'ready' && (read.message === null ? <p>这句原话已经读不到了。</p> : <Quote>{read.message}</Quote>)}
    </div>
  );
}
