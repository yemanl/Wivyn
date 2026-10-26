import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

// The owner's message sits on the right in a bubble; Wivyn's words are plain text on the page, led by the dango.
export function Message({ from, className, ...props }: ComponentProps<'div'> & { from: 'user' | 'assistant' }) {
  return <div data-from={from} className={cn('group flex min-w-0 flex-col gap-1.5', from === 'user' ? 'items-end text-right' : 'items-stretch', className)} {...props} />;
}

export function MessageContent({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={cn(
        'select-text whitespace-pre-wrap break-words text-left text-read text-foreground [overflow-wrap:anywhere]',
        'group-data-[from=user]:max-w-[80%] group-data-[from=user]:rounded-[18px] group-data-[from=user]:rounded-br-md group-data-[from=user]:bg-highlight group-data-[from=user]:px-4 group-data-[from=user]:py-2.5 group-data-[from=user]:leading-[1.6]',
        className,
      )}
      {...props}
    />
  );
}
