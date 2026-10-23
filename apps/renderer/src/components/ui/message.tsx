import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

export function Message({ from, className, ...props }: ComponentProps<'div'> & { from: 'user' | 'assistant' }) {
  return <div className={cn('min-w-0 space-y-2', from === 'user' ? 'text-muted-foreground' : 'text-foreground', className)} {...props} />;
}

export function MessageContent({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('select-text whitespace-pre-wrap break-words text-read [overflow-wrap:anywhere]', className)} {...props} />;
}
