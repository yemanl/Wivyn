import { useRef, type ComponentProps, type KeyboardEvent } from 'react';
import { ArrowUpIcon, SquareIcon } from 'lucide-react';
import { Bud } from '@/dango/Dango';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from '@/components/ui/input-group';
import { sendsOnEnter } from '@/composer/keys';
import { cn } from '@/lib/utils';

// AI Elements Prompt Input, trimmed to the form, textarea, footer and submit; the composer adds its menu and images.
// The submit crossfades into stop (Cult UI): two stacked buttons, opacity and transform only.

export type PromptInputMode = 'send' | 'busy' | 'stop' | 'stopping';

export function PromptInput({ className, children, onSubmit, ...props }: Omit<ComponentProps<'form'>, 'onSubmit'> & { onSubmit: () => void }) {
  return (
    <form className={cn('w-full', className)} onSubmit={event => { event.preventDefault(); onSubmit(); }} {...props}>
      <InputGroup className="rounded-3xl border-border bg-card shadow-card has-[[data-slot=input-group-control]:focus-visible]:border-line-2 has-[[data-slot=input-group-control]:focus-visible]:ring-ring/10">{children}</InputGroup>
    </form>
  );
}

export function PromptInputTextarea({ className, onKeyDown, onCompositionStart, onCompositionEnd, ...props }: ComponentProps<typeof InputGroupTextarea>) {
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
      className={cn('field-sizing-content max-h-48 min-h-16 px-[18px] pt-3.5 text-read leading-[1.6] placeholder:text-disabled-foreground', className)}
      onCompositionStart={event => { composing.current = true; onCompositionStart?.(event); }}
      onCompositionEnd={event => { composing.current = false; onCompositionEnd?.(event); }}
      onKeyDown={handleKeyDown}
      {...props}
    />
  );
}

export function PromptInputFooter({ className, ...props }: Omit<ComponentProps<typeof InputGroupAddon>, 'align'>) {
  return <InputGroupAddon align="block-end" className={cn('justify-between gap-2 px-3 pb-2.5 pl-3.5', className)} {...props} />;
}

export function PromptInputSubmit({ mode = 'send', onStop, className, ...props }: ComponentProps<typeof InputGroupButton> & { mode?: PromptInputMode | undefined; onStop?: (() => void) | undefined }) {
  const stopped = mode === 'stop' || mode === 'stopping';
  const fade = 'transition-[opacity,transform,background-color] duration-240 ease-soft';
  const shape = 'size-9 rounded-xl [&_svg:not([class*=size-])]:size-[18px]';
  return (
    <span data-prompt-mode={mode} className={cn('relative ml-auto inline-flex', className)}>
      <InputGroupButton type="submit" variant="default" size="icon-sm" aria-label={mode === 'busy' ? '正在发送' : '发送'} aria-busy={mode === 'busy'} tabIndex={stopped ? -1 : undefined} className={cn(shape, fade, stopped && 'pointer-events-none scale-[.88] opacity-0')} {...props}>
        {mode === 'busy' ? <Bud className="text-primary-foreground" /> : <ArrowUpIcon strokeWidth={2.2} className="group-hover/button:animate-icon-up motion-reduce:animate-none" />}
      </InputGroupButton>
      <InputGroupButton type="button" variant="default" size="icon-sm" aria-label="停止" aria-busy={mode === 'stopping'} onClick={onStop} disabled={mode === 'stopping'} className={cn('absolute inset-0 bg-primary-pressed hover:bg-primary-pressed/90', shape, fade, stopped ? 'opacity-100' : 'pointer-events-none scale-[.88] opacity-0')}>
        {mode === 'stopping' ? <Bud className="text-primary-foreground" /> : <SquareIcon className="size-[11px] fill-current" />}
      </InputGroupButton>
    </span>
  );
}
