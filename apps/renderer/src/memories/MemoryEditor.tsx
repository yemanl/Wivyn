import type { MemoryCategory, MemoryRecord } from '@wivyn/contracts';
import { useEffect, useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Quote } from '@/inbox/InboxDetail';
import { categories, length, PROJECT_MAX, TEXT_MAX } from './describe';
import { editDraft, useMemoriesView, type Draft } from './memories-store';
import type { MemoryWrite } from './memory-writes';
import { writeMemory } from './use-memories';

const toggleItem = 'text-subtle-foreground data-[state=on]:text-foreground';

function problem(draft: Draft) {
  if (length(draft.text) < 1 || length(draft.text) > TEXT_MAX) return `写 1–${TEXT_MAX} 个字。`;
  if (draft.project !== null && (length(draft.project) < 1 || length(draft.project) > PROJECT_MAX)) return `项目名写 1–${PROJECT_MAX} 个字。`;
  return null;
}

function writeOf(draft: Draft): MemoryWrite {
  const fields = {
    text: draft.text.trim(), category: draft.category,
    scope: draft.project === null ? { kind: 'global' as const } : { kind: 'project' as const, projectKey: draft.project.trim() },
  };
  return draft.base
    ? { kind: 'update', input: { id: draft.id, expectedRevision: draft.base.revision, patch: fields } }
    : { kind: 'create', input: { id: draft.id, ...fields, source: { kind: 'manual' } } };
}

type Props = { draft: Draft; writable: boolean; saved: (record: MemoryRecord) => void };

/** Writes a new memory or edits one in place. A save whose reply is lost locks the draft until it is settled. */
export function MemoryEditor({ draft, writable, saved }: Props) {
  const id = useId();
  const { set } = useMemoriesView();
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  const text = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { text.current?.focus(); }, [draft.id]);
  const locked = busy || draft.unconfirmed !== null;
  const change = (patch: Partial<Draft>) => set({ draft: { ...draft, ...patch } });

  const save = async () => {
    const error = draft.unconfirmed ? null : problem(draft);
    setShown(error);
    if (error) return;
    const write = draft.unconfirmed ?? writeOf(draft);
    setBusy(true);
    const outcome = await writeMemory(write);
    setBusy(false);
    // The owner may have moved on; only settle the draft this save belongs to.
    if (useMemoriesView.getState().draft?.id !== draft.id) return;
    if (outcome.status === 'saved') { toast.success('已保存。'); saved(outcome.record); }
    else if (outcome.status === 'conflict') change({ unconfirmed: null, conflict: { current: outcome.current } });
    else change({ unconfirmed: outcome.status === 'lost' ? write : null });
  };

  return (
    <form className="flex flex-col gap-3" aria-label={draft.base ? '编辑记忆' : '新记忆'} onSubmit={event => { event.preventDefault(); void save(); }}>
      <label htmlFor={`${id}-text`} className="sr-only">记忆内容</label>
      <Textarea
        ref={text} id={`${id}-text`} rows={3} value={draft.text} disabled={locked} aria-invalid={shown !== null || undefined}
        placeholder="比如：我更喜欢简短的回答，先给结论。" className="max-h-60 bg-background"
        onChange={event => change({ text: event.target.value })}
      />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-subtle-foreground">
        <span className="flex items-center gap-1">
          分类
          <ToggleGroup type="single" size="sm" value={draft.category} disabled={locked} aria-label="分类"
            onValueChange={value => { if (value) change({ category: value as MemoryCategory }); }}>
            {categories.map(c => <ToggleGroupItem key={c.value} value={c.value} className={toggleItem}>{c.label}</ToggleGroupItem>)}
          </ToggleGroup>
        </span>
        <span className="flex items-center gap-1">
          用于
          <ToggleGroup type="single" size="sm" value={draft.project === null ? 'global' : 'project'} disabled={locked} aria-label="用于"
            onValueChange={value => { if (value) change({ project: value === 'global' ? null : draft.base?.scope.kind === 'project' ? draft.base.scope.projectKey : '' }); }}>
            <ToggleGroupItem value="global" className={toggleItem}>所有对话</ToggleGroupItem>
            <ToggleGroupItem value="project" className={toggleItem}>一个项目</ToggleGroupItem>
          </ToggleGroup>
          {draft.project !== null && (
            <Input aria-label="项目名" className="h-7 w-36 bg-background text-xs" placeholder="项目名" maxLength={PROJECT_MAX * 2}
              value={draft.project} disabled={locked} onChange={event => change({ project: event.target.value })} />
          )}
        </span>
      </div>
      {draft.project !== null && <p className="-mt-1 text-xs text-subtle-foreground">项目名只用来归类，不授予访问任何文件夹的权限。</p>}
      {shown && <p role="alert" className="text-xs text-destructive">{shown}</p>}
      {draft.unconfirmed && <p role="status" className="text-xs text-destructive">没能确认是否已保存。内容先锁定，再试一次会原样重试，不会重复保存。</p>}
      {draft.conflict && <Conflict draft={draft} />}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={!writable || busy || draft.conflict !== null}>{draft.unconfirmed ? '重试保存' : '保存'}</Button>
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => set({ draft: null })}>{draft.unconfirmed ? '放弃' : '取消'}</Button>
      </div>
    </form>
  );
}

/** The Engine holds another version: show it, keep the draft, and let the owner start from the latest. */
function Conflict({ draft }: { draft: Draft }) {
  const { set } = useMemoriesView();
  const current = draft.conflict?.current ?? null;
  const same = current !== null && current.revision === draft.base?.revision;
  return (
    <div role="status" className="flex flex-col gap-2 rounded-md border p-3 text-xs text-muted-foreground">
      {current === null ? <p>这条记忆已经不在了（被遗忘或删除），没有保存。</p>
        : same ? <p>已有一条内容相同的记忆，没有保存。</p>
          : <><p>这条记忆在你编辑时变了，没有保存。现在保存的是：</p><Quote>{current.text}</Quote></>}
      {current !== null && !same && (
        <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => set({ draft: editDraft(current) })}>
          放弃我的修改，从最新版本改
        </Button>
      )}
    </div>
  );
}
