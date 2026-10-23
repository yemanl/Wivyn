import { useRef, type ComponentProps, type KeyboardEvent } from 'react';
import { ArrowUpIcon, LoaderCircleIcon } from 'lucide-react';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from '@/components/ui/input-group';
import { sendsOnEnter } from '@/composer/keys';
import { cn } from '@/lib/utils';

// AI Elements Prompt Input, trimmed to the form, textarea, footer and submit: no attachments,
// model select, command menu or stop (the Engine cannot cancel a turn yet, WIVYN-17).

export function PromptInput({ className, children, onSubmit, ...props }: Omit<ComponentProps<'form'>, 'onSubmit'> & { onSubmit: () => void }) {
  return (
    <form className={cn('w-full', className)} onSubmit={event => { event.preventDefault(); onSubmit(); }} {...props}>
      <InputGroup className="overflow-hidden rounded-xl bg-card">{children}</InputGroup>
    </form>
  );
}

export function PromptInputTextarea({ className, onKeyDown, ...props }: ComponentProps<typeof InputGroupTextarea>) {
  const composing = useRef(false);
  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || event.key !== 'Enter') return;
    if (!sendsOnEnter({ ...event, isComposing: event.nativeEvent.isComposing }, composing.current)) return;
    event.preventDefault();
    const submit = event.currentTarget.form?.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (!submit?.disabled) event.currentTarget.form?.requestSubmit();
  };
  return (
    <InputGroupTextarea
      className={cn('field-sizing-content max-h-48 min-h-16 px-3.5 pt-3 text-read', className)}
      onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={() => { composing.current = false; }}
      onKeyDown={handleKeyDown}
      {...props}
    />
  );
}

export function PromptInputFooter({ className, ...props }: Omit<ComponentProps<typeof InputGroupAddon>, 'align'>) {
  return <InputGroupAddon align="block-end" className={cn('justify-between gap-2 px-3 pb-2.5', className)} {...props} />;
}

export function PromptInputSubmit({ busy, className, ...props }: ComponentProps<typeof InputGroupButton> & { busy: boolean }) {
  return (
    <InputGroupButton type="submit" variant="default" size="icon-sm" aria-label={busy ? '正在发送' : '发送'} aria-busy={busy} className={cn('ml-auto', className)} {...props}>
      {busy ? <LoaderCircleIcon className="animate-spin" /> : <ArrowUpIcon />}
    </InputGroupButton>
  );
}
