import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { PencilLine, Search, Trash2, X } from 'lucide-react';
import { hiraeth, readEvent, type MemoryFile, type MemoryHit, type SessionHit } from '@wivyn/accord';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { bridge, vines } from '@/lib/bridge';
import { cn } from '@/lib/utils';
import { Markdown } from '@/markdown/Markdown';
import { useWorkspace } from '@/app-shell/workspace';
import type { VinePageProps } from '../types';
import { memoryGroups, memoryLabel, memoryPurpose } from './memory-groups';

type Found = { query: string; memory: MemoryHit[]; sessions: SessionHit[] };
type Editing = { draft: string; changedElsewhere: boolean };

/**
 * Hiraeth's page: every memory file as it is on disk, by kind, shown as Markdown and edited in place, with search over
 * memory and past conversations. Saving writes the file; the next turn of any conversation reads it.
 */
export function HiraethPage({ active }: VinePageProps) {
  const { openConversation, writable } = useWorkspace();
  const [files, setFiles] = useState<MemoryFile[]>();
  const [selected, setSelected] = useState<string>();
  const [text, setText] = useState<string>();
  const [editing, setEditing] = useState<Editing>();
  const [deleting, setDeleting] = useState(false);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Found>();
  const [error, setError] = useState('');
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;

  const file = files?.find(item => item.path === selected);
  const groups = useMemo(() => memoryGroups(files ?? []), [files]);

  const loadFiles = useCallback(async () => {
    try {
      const listed = (await vines.hiraeth.files({})).files;
      setFiles(listed);
      setSelected(current => current && listed.some(item => item.path === current) ? current : listed[0]?.path);
      setError('');
    } catch { setError('记忆文件读取失败，请重试。'); }
  }, []);

  const loadText = useCallback(async (path: string | undefined) => {
    if (!path) return setText(undefined);
    try { setText((await vines.hiraeth.read({ path })).text); } catch { setText(undefined); setError('这个文件读取失败。'); }
  }, []);

  useEffect(() => { if (active) void loadFiles(); }, [active, loadFiles]);
  useEffect(() => { void loadText(selected); }, [selected, loadText]);
  // Any change on disk, by Wivyn, Vesper or another program: the list and the open file follow, unless a draft is open.
  useEffect(() => bridge().on(event => {
    if (!readEvent(hiraeth, 'changed', event)) return;
    void loadFiles();
    if (editingRef.current) setEditing(current => current && { ...current, changedElsewhere: true });
    else void loadText(selectedRef.current);
  }), [loadFiles, loadText]);

  function open(path: string) {
    if (editing && !window.confirm('放弃没有保存的修改？')) return;
    setEditing(undefined);
    setDeleting(false);
    setFound(undefined);
    setSelected(path);
  }

  async function save() {
    if (!file || !editing) return;
    try {
      await vines.hiraeth.write({ path: file.path, text: editing.draft });
      setText(editing.draft);
      setEditing(undefined);
      setError('');
    } catch { setError('保存失败，文件没有改动。'); }
  }

  async function remove() {
    if (!file) return;
    try {
      await vines.hiraeth.remove({ path: file.path });
      setDeleting(false);
      setText('');
      await loadFiles();
    } catch { setError('删除失败。'); }
  }

  async function search() {
    const words = query.trim();
    if (!words) return setFound(undefined);
    try { setFound({ query: words, ...await vines.hiraeth.search({ query: words }) }); setError(''); } catch { setError('搜索失败，请重试。'); }
  }

  function keys(event: KeyboardEvent) {
    if ((event.metaKey || event.ctrlKey) && event.key === 's') { event.preventDefault(); void save(); }
    if (event.key === 'Escape') setEditing(undefined);
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-11 shrink-0 items-center gap-3 px-6">
        <h1 className="text-sm font-medium">记忆</h1>
        <form role="search" onSubmit={event => { event.preventDefault(); void search(); }} className="relative ml-auto w-72">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-subtle-foreground" />
          <Input aria-label="搜索记忆和对话" placeholder="搜索记忆和对话" value={query} onChange={event => setQuery(event.target.value)} className="h-7 pl-8" />
        </form>
      </header>
      {error && <p role="alert" className="px-6 pb-2 text-sm text-destructive">{error}</p>}
      <div className="flex min-h-0 flex-1">
        <nav aria-label="记忆文件" className="w-56 shrink-0 overflow-y-auto px-3 pt-2 pb-6">
          {groups.map(group => (
            <section key={group.title} className="pb-4">
              <h2 className="px-2 pb-1 text-xs text-subtle-foreground">{group.title}</h2>
              <ul>
                {group.files.map(item => (
                  <li key={item.path}>
                    <button type="button" onClick={() => open(item.path)} aria-current={item.path === selected && !found ? 'page' : undefined}
                      className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm transition-colors hover:bg-accent',
                        item.path === selected && !found && 'bg-accent font-medium', item.modified === null && 'text-subtle-foreground')}>
                      <span className="min-w-0 flex-1 truncate">{memoryLabel(item)}</span>
                      {item.modified === null && <span className="text-xs">未写</span>}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </nav>
        <div data-scroller className="min-w-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[720px] px-8 pt-4 pb-16">
            {found ? <Results found={found} open={open} openConversation={openConversation} close={() => setFound(undefined)} />
              : file && (
                <article aria-label={memoryLabel(file)}>
                  <div className="flex items-start gap-3 pb-6">
                    <div className="min-w-0 flex-1">
                      <h2 className="text-lg font-medium">{memoryLabel(file)}</h2>
                      <p className="pt-1 text-sm text-muted-foreground">{memoryPurpose(file)}</p>
                      <p className="break-all pt-1 text-xs text-subtle-foreground">{file.path}</p>
                    </div>
                    {editing ? <>
                      <Button size="sm" onClick={() => void save()} disabled={!writable}>保存</Button>
                      <Button size="sm" variant="ghost" onClick={() => setEditing(undefined)}>取消</Button>
                    </> : <>
                      <Button size="sm" variant="ghost" aria-label={`编辑 ${memoryLabel(file)}`} disabled={!writable || text === undefined} onClick={() => setEditing({ draft: text ?? '', changedElsewhere: false })}>
                        <PencilLine className="group-hover/button:animate-icon-wiggle motion-reduce:animate-none" />编辑
                      </Button>
                      {file.modified !== null && <Button size="icon-sm" variant="ghost" aria-label={`删除 ${memoryLabel(file)}`} disabled={!writable} onClick={() => setDeleting(true)}>
                        <Trash2 className="group-hover/button:animate-icon-lift motion-reduce:animate-none" />
                      </Button>}
                    </>}
                  </div>
                  {deleting && (
                    <div role="group" aria-label="确认删除" className="mb-6 flex items-center gap-3 rounded-xl border border-line-2 bg-surface px-4 py-3 text-sm">
                      <span className="flex-1">删除 {memoryLabel(file)}？Wivyn 之后就不再记得里面的内容。</span>
                      <Button size="sm" variant="destructive" onClick={() => void remove()}>删除</Button>
                      <Button size="sm" variant="ghost" onClick={() => setDeleting(false)}>取消</Button>
                    </div>
                  )}
                  {editing ? <>
                    {editing.changedElsewhere && <p role="status" className="pb-3 text-sm text-waiting">这个文件刚在别处改过，保存会用你的版本覆盖它。</p>}
                    <Textarea aria-label={`${memoryLabel(file)} 的内容`} autoFocus value={editing.draft} onKeyDown={keys}
                      onChange={event => setEditing({ ...editing, draft: event.target.value })} className="min-h-[60vh] font-mono text-[13px] leading-6" />
                  </> : text ? <Markdown text={text} /> : (
                    <p className="text-sm text-subtle-foreground">{text === undefined ? '读取中…' : '还没有内容。点“编辑”写下第一条。'}</p>
                  )}
                </article>
              )}
          </div>
        </div>
      </div>
    </div>
  );
}

function Results({ found, open, openConversation, close }: { found: Found; open(path: string): void; openConversation(id: string): void; close(): void }) {
  return (
    <section aria-label="搜索结果">
      <div className="flex items-center gap-2 pb-6">
        <h2 className="flex-1 text-lg font-medium">“{found.query}”</h2>
        <Button size="icon-sm" variant="ghost" aria-label="关闭搜索结果" onClick={close}><X /></Button>
      </div>
      <h3 className="pb-2 text-xs text-subtle-foreground">记忆</h3>
      {found.memory.length ? found.memory.map(hit => (
        <button type="button" key={`${hit.path}:${hit.line}`} onClick={() => open(hit.path)} className="block w-full rounded-md px-2 py-2 text-left hover:bg-accent">
          <span className="block truncate text-xs text-subtle-foreground">{hit.path}:{hit.line}</span>
          <span className="block text-sm">{hit.snippet}</span>
        </button>
      )) : <p className="px-2 pb-2 text-sm text-subtle-foreground">记忆里没有。</p>}
      <h3 className="pt-6 pb-2 text-xs text-subtle-foreground">对话</h3>
      {found.sessions.length ? found.sessions.map(hit => (
        <button type="button" key={`${hit.conversationId}:${hit.at}`} onClick={() => openConversation(hit.conversationId)} className="block w-full rounded-md px-2 py-2 text-left hover:bg-accent">
          <span className="block truncate text-xs text-subtle-foreground">{hit.title} · {hit.at.slice(0, 16).replace('T', ' ')} · {hit.role === 'owner' ? '你' : 'Wivyn'}</span>
          <span className="block text-sm">{hit.snippet}</span>
        </button>
      )) : <p className="px-2 text-sm text-subtle-foreground">对话里没有。</p>}
    </section>
  );
}
