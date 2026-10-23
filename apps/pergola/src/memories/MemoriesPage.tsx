import type { MemoryCategory, MemoryRecord } from '@wivyn/accord';
import { PenLine, Plus, Search, Sparkle } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { bridge } from '@/lib/bridge';
import { relativeTime } from '@/lib/time';
import { RowGroup, WorkRow } from '@/work-row/WorkRow';
import { authorityText, categories, categoryLabel, firstLine, isOwners, QUERY_MAX, scopeText } from './describe';
import { MemoryDetail } from './MemoryDetail';
import { MemoryEditor } from './MemoryEditor';
import { newDraft, useMemoriesView } from './memories-store';
import { SEARCH_LIMIT, useAutomaticMemory, useMemories } from './use-memories';

type Props = {
  titles: Map<string, string>;
  writable: boolean;
  openConversation: (conversationId: string) => void;
};

/** Typing settles for a moment before it becomes a search. */
function useSettled(value: string, ms = 250) {
  const [settled, setSettled] = useState(value);
  useEffect(() => { const timer = setTimeout(() => setSettled(value), ms); return () => clearTimeout(timer); }, [value, ms]);
  return settled;
}

/** What Wivyn keeps about the owner: the automatic-learning switch, search, and every active memory. */
export function MemoriesPage({ titles, writable, openConversation }: Props) {
  const { query, category, openId, draft, set } = useMemoriesView();
  const searched = Array.from(useSettled(query).trim()).slice(0, QUERY_MAX).join('');
  const [read, reload] = useMemories(searched, category);
  // A failed refresh keeps the last list; only the first read shows its own failure.
  const last = useRef<MemoryRecord[] | null>(null);
  if (read.status === 'ready') last.current = read.value;
  const records = last.current;

  const saved = (record: MemoryRecord) => { set({ draft: null, openId: record.id }); reload(); };
  const groups = searched
    ? [{ label: `搜索结果（最多 ${SEARCH_LIMIT} 条）`, items: records ?? [] }]
    : categories.filter(c => category === 'all' || c.value === category)
      .map(c => ({ label: c.label, items: (records ?? []).filter(r => r.category === c.value) }));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-11 shrink-0 items-center gap-4 px-5">
        <h1 className="text-sm font-medium">Hiraeth</h1>
        <ToggleGroup type="single" size="sm" value={category} aria-label="分类" className="ml-auto"
          onValueChange={value => { if (value) set({ category: value as MemoryCategory | 'all' }); }}>
          {[{ value: 'all', label: '全部' }, ...categories].map(c => (
            <ToggleGroupItem key={c.value} value={c.value} className="text-subtle-foreground data-[state=on]:text-foreground">{c.label}</ToggleGroupItem>
          ))}
        </ToggleGroup>
        <Button size="sm" disabled={!writable || draft !== null} onClick={() => set({ draft: newDraft(), openId: null })}><Plus />新记忆</Button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-4 px-5 pt-3 pb-8">
          <AutomaticMemory writable={writable} />
          <InputGroup className="bg-background">
            <InputGroupAddon><Search /></InputGroupAddon>
            <InputGroupInput type="search" aria-label="搜索记忆" placeholder="搜索记忆" value={query} maxLength={QUERY_MAX * 2}
              onChange={event => set({ query: event.target.value })} />
          </InputGroup>
          {draft && !draft.base && (
            <section aria-label="新记忆" className="rounded-lg bg-muted px-3 py-3 pl-10">
              <MemoryEditor draft={draft} writable={writable} saved={saved} />
            </section>
          )}
          {records === null ? (
            read.status === 'failed'
              ? <p className="py-16 text-center text-sm text-subtle-foreground" role="status">暂时读不到记忆，正在重试。</p>
              : <div className="space-y-2 px-3 pt-3" role="status" aria-label="正在读取记忆"><Skeleton className="h-3.5 w-1/2" /><Skeleton className="h-3 w-1/3" /></div>
          ) : (
            <div className="-mt-4 flex flex-col">
              {read.status === 'failed' && <p className="px-3 pt-3 text-xs text-waiting" role="status">暂时无法更新，显示的是上次读取的内容。</p>}
              {records.length === 0 && (
                <p className="py-16 text-center text-sm text-subtle-foreground">
                  {searched ? '没有匹配的记忆。' : category !== 'all' ? `「${categoryLabel[category]}」下还没有记忆。` : '还没有记忆。写下你希望 Wivyn 一直记得的事，或打开自动记忆让它从对话里学。'}
                </p>
              )}
              {groups.map(({ label, items }) => items.length > 0 && (
                <RowGroup key={label} label={label} count={searched ? undefined : items.length}>
                  {items.map(record => (
                    <WorkRow
                      key={record.id}
                      icon={isOwners(record) ? PenLine : Sparkle}
                      iconTone={isOwners(record) ? 'text-primary' : undefined}
                      title={firstLine(record.text)}
                      line={draft?.id === record.id ? '编辑中' : [searched && categoryLabel[record.category], scopeText(record.scope), authorityText(record)].filter(Boolean).join(' · ')}
                      meta={relativeTime(record.updatedAt)}
                      open={openId === record.id}
                      onOpenChange={value => set({ openId: value ? record.id : null })}
                    >
                      {draft?.id === record.id && draft.base
                        ? <MemoryEditor draft={draft} writable={writable} saved={saved} />
                        : <MemoryDetail record={record} writable={writable} titles={titles} openConversation={openConversation} changed={reload} />}
                    </WorkRow>
                  ))}
                </RowGroup>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Learning on its own sends finished conversations to the model service, so it says so next to the switch. */
function AutomaticMemory({ writable }: { writable: boolean }) {
  const id = useId();
  const [read, reload] = useAutomaticMemory();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const status = read.status === 'ready' ? read.value : null;

  const toggle = async (enabled: boolean) => {
    setBusy(true);
    setFailed(false);
    // Setting the same value twice is harmless, so a lost reply only needs a re-read.
    try { await bridge().automaticMemory.setEnabled(enabled); } catch { setFailed(true); }
    setBusy(false);
    reload();
  };

  const note = !status ? (read.status === 'failed' ? '暂时读不到状态。' : '正在读取…')
    : !status.available ? '模型服务不可用，暂时学不了；手写的记忆不受影响。'
      : status.blocked ? '已遗忘的内容太多，自动学习暂停；手写的记忆不受影响。'
        : status.enabled ? '对话结束后，Wivyn 会用你配置的模型服务找出值得记住的事。每次多一次模型请求。'
          : '关闭时 Wivyn 不会从对话里学习。';

  return (
    <section aria-label="自动记忆" className="flex items-start gap-3 rounded-lg border px-4 py-3">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <label htmlFor={id} className="text-sm font-medium">自动记忆</label>
        <p className="text-xs text-subtle-foreground">{note}</p>
        {failed && <p role="status" className="text-xs text-destructive">没能确认开关是否生效，已重新读取。</p>}
        {status?.enabled && <p className="text-xs text-subtle-foreground">关闭后不再发起新的学习，已经发出的请求收不回。用到的记忆也会随对话发给模型服务。</p>}
      </div>
      <Switch id={id} className="mt-0.5" checked={status?.enabled ?? false}
        disabled={!writable || busy || !status || (!status.enabled && (status.blocked || !status.available))}
        onCheckedChange={value => void toggle(value)} />
    </section>
  );
}
