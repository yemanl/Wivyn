import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

// The owner's message sits on the right, Wivyn's on the left; labels and notes align with their bubble.
export function Message({ from, className, ...props }: ComponentProps<'div'> & { from: 'user' | 'assistant' }) {
  return <div data-from={from} className={cn('group flex min-w-0 flex-col gap-1.5', from === 'user' ? 'items-end text-right' : 'items-start', className)} {...props} />;
}

export function MessageContent({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={cn(
        'max-w-[85%] select-text whitespace-pre-wrap break-words rounded-xl px-4 py-2.5 text-left text-read text-foreground [overflow-wrap:anywhere]',
        'bg-muted group-data-[from=user]:bg-highlight',
        className,
      )}
      {...props}
    />
  );
}
