import { useEffect, useId, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { toast } from 'sonner';
import { useWorkspace } from '@/app-shell/workspace';
import { PromptInputTextarea } from '@/components/ui/prompt-input';
import type { ComposerSuggestion } from '@/vines/types';
import { optionId, SuggestionMenu } from './SuggestionMenu';
import { applySuggestion, moveActive, triggerAt } from './suggest';
import { useSuggestions } from './use-suggestions';

/** Keys an input method is still using: Enter that confirms a composition must never choose. */
const composingKey = (event: KeyboardEvent) => event.nativeEvent.isComposing || event.keyCode === 229;

/**
 * The message input, and over it the menu of what the Vines offer for the `@` or `/` being typed. The menu opens on
 * text, never on an input method's letters still composing. Choosing replaces the typed word with the suggestion's
 * text and runs what it does; Escape closes the menu until another trigger is typed.
 */
export function ComposerInput({ conversationId, draft, onDraft, onPaste, menu, placeholder, readOnly, disabled }: {
  conversationId: string;
  draft: string;
  onDraft(text: string): void;
  onPaste(event: ClipboardEvent<HTMLTextAreaElement>): void;
  /** The menu may open: the input takes text now. */
  menu: boolean;
  placeholder: string | undefined;
  readOnly: boolean;
  disabled: boolean;
}) {
  const workspace = useWorkspace();
  const textarea = useRef<HTMLTextAreaElement>(null);
  const menuId = useId();
  const [caret, setCaret] = useState(0);
  const [composing, setComposing] = useState(false);
  const [closed, setClosed] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const found = menu ? triggerAt(draft, caret, composing) : null;
  const key = found && `${found.char}:${found.start}`;
  const trigger = found && key !== closed ? found : null;
  const groups = useSuggestions(conversationId, trigger);
  const items = groups.flatMap(group => group.items);
  const open = trigger !== null && items.length > 0;
  const gone = found === null;
  useEffect(() => { setActive(0); }, [trigger?.char, trigger?.query, items.length]);
  // A menu closed with Escape opens again for the next trigger.
  useEffect(() => { if (gone) setClosed(null); }, [gone]);

  const readCaret = () => setCaret(textarea.current?.selectionStart ?? 0);

  function choose(item: ComposerSuggestion) {
    if (!trigger) return;
    const next = applySuggestion(draft, trigger, item.insert);
    onDraft(next.text);
    setCaret(next.caret);
    requestAnimationFrame(() => { textarea.current?.focus(); textarea.current?.setSelectionRange(next.caret, next.caret); });
    if (item.run) Promise.resolve(item.run({ conversationId, workspace })).catch(() => toast.error(`「${item.label}」没有完成，可以再试一次。`));
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!open || composingKey(event)) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') setActive(moveActive(active, event.key === 'ArrowDown' ? 1 : -1, items.length));
    else if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') choose(items[active]!);
    else if (event.key === 'Escape') setClosed(key);
    else return;
    event.preventDefault();
  }

  return (
    <>
      {open && <SuggestionMenu id={menuId} groups={groups} active={active} onChoose={choose} onActive={setActive} />}
      <PromptInputTextarea
        ref={textarea}
        aria-label="消息"
        aria-autocomplete="list"
        aria-controls={open ? menuId : undefined}
        aria-activedescendant={open ? optionId(menuId, active) : undefined}
        placeholder={placeholder}
        value={draft}
        readOnly={readOnly}
        disabled={disabled}
        onChange={event => { onDraft(event.currentTarget.value); setCaret(event.currentTarget.selectionStart); }}
        onSelect={readCaret}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={() => { setComposing(false); readCaret(); }}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
      />
    </>
  );
}
