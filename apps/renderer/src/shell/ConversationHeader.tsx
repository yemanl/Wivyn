import { useState } from 'react';
import type { ReactNode } from 'react';
import { Archive, ArchiveRestore, Info, Pencil, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { HeaderAction } from './HeaderAction';

type Current = { conversationId: string; title: string; archived: boolean };

export function ConversationHeader({ current, conversationId, visible, disabled, findOpen, onFind, onRename, onArchive, pinControls }: {
  current: Current | undefined; conversationId: string | undefined; visible: boolean; disabled: boolean; findOpen: boolean;
  onFind(): void; onRename(title: string): void; onArchive(archived: boolean): void; pinControls: ReactNode;
}) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const editing = !!current && renaming === current.conversationId;
  return <header className="context-bar flex h-[54px] min-h-[54px] shrink-0 items-center gap-3 px-5">
    {visible && (editing ? <form className="flex min-w-0 flex-1 items-center gap-2" onSubmit={event => { event.preventDefault(); if (title.trim()) { onRename(title); setRenaming(null); } }}>
      <label htmlFor="conversation-title" className="sr-only">Conversation title</label>
      <Input id="conversation-title" className="h-8 max-w-sm" maxLength={100} value={title} onChange={event => setTitle(event.target.value)} autoFocus required
        onKeyDown={event => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); setRenaming(null); } }} />
      <Button size="sm" type="submit">Save title</Button>
      <Button size="sm" variant="ghost" type="button" onClick={() => setRenaming(null)}>Cancel</Button>
    </form> : <h2 className="active-context min-w-0 flex-1 truncate text-sm font-medium text-foreground" aria-label="Current conversation">{current?.title ?? 'Conversation'}</h2>)}
    {!visible && <span className="flex-1" />}
    {visible && <div className="flex shrink-0 items-center gap-0.5">
      <HeaderAction id="find-launcher" label="Find in conversation" icon={Search} aria-expanded={findOpen} disabled={disabled} onClick={onFind} />
      {current && <>
        {pinControls}
        <HeaderAction label="Rename" icon={Pencil} disabled={disabled} onClick={() => { setRenaming(current.conversationId); setTitle(current.title); }} />
        <HeaderAction label={current.archived ? 'Restore' : 'Archive'} icon={current.archived ? ArchiveRestore : Archive} disabled={disabled} onClick={() => onArchive(!current.archived)} />
      </>}
      <Popover>
        <PopoverTrigger asChild><Button type="button" variant="ghost" size="icon-sm" aria-label="Conversation information" className="text-subtle-foreground hover:text-foreground"><Info aria-hidden="true" /></Button></PopoverTrigger>
        <PopoverContent forceMount align="end" className="info-panel data-closed:hidden w-80 gap-2 p-4 text-[13px] leading-relaxed">
          <strong className="font-medium">Saved conversation</strong>
          <p className="text-xs text-subtle-foreground">Conversation ID</p>
          <span aria-label="Conversation ID" className="font-mono text-xs break-all text-muted-foreground">{conversationId}</span>
          <p className="text-muted-foreground">History is stored locally and restored when you reopen Wivyn.</p>
          <p className="text-muted-foreground">When you send a message using an online model, your message and conversation context may be sent to your configured model provider.</p>
        </PopoverContent>
      </Popover>
    </div>}
  </header>;
}
