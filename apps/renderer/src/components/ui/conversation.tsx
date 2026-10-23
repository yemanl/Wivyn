import { ArrowDownIcon } from 'lucide-react';
import type { ComponentProps } from 'react';
import { StickToBottom, useStickToBottomContext } from 'use-stick-to-bottom';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export function Conversation({ className, ...props }: ComponentProps<typeof StickToBottom>) {
  return <StickToBottom className={cn('relative min-h-0 flex-1 overflow-hidden', className)} initial={false} resize="instant" {...props} />;
}

export function ConversationContent({ className, ...props }: ComponentProps<typeof StickToBottom.Content>) {
  const context = useStickToBottomContext();
  const { children, scrollClassName, ...contentProps } = props;
  return (
    <div ref={context.scrollRef} role="region" aria-label="消息阅读区" tabIndex={0} className={cn('size-full overflow-y-auto overscroll-contain outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring', scrollClassName)} style={{ scrollbarGutter: 'stable both-edges' }}>
      <div ref={context.contentRef} className={cn('mx-auto flex w-full max-w-[808px] flex-col gap-9 px-6 pt-7 pb-24', className)} {...contentProps}>
        {typeof children === 'function' ? children(context) : children}
      </div>
    </div>
  );
}

export function ConversationScrollButton() {
  const { isAtBottom, scrollToBottom } = useStickToBottomContext();
  if (isAtBottom) return null;
  return (
    <Button className="absolute bottom-5 left-1/2 -translate-x-1/2 shadow-sm" variant="outline" onClick={() => void scrollToBottom({ animation: 'instant' })}>
      <ArrowDownIcon aria-hidden="true" />回到最新
    </Button>
  );
}
