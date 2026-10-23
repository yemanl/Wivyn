import { ChevronDownIcon, ListTreeIcon } from 'lucide-react';
import type { ComponentProps } from 'react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { cn } from '@/lib/utils';

export function ChainOfThought(props: ComponentProps<typeof Collapsible>) {
  return <Collapsible {...props} />;
}

export function ChainOfThoughtHeader({ children, className, ...props }: ComponentProps<typeof CollapsibleTrigger>) {
  return (
    <CollapsibleTrigger className={cn('group flex w-full items-center gap-2 rounded-md py-2 text-left text-xs text-subtle-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring', className)} {...props}>
      <ListTreeIcon className="size-3.5" aria-hidden="true" />
      <span className="flex-1">{children}</span>
      <ChevronDownIcon className="size-3.5 transition-transform group-data-open:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
    </CollapsibleTrigger>
  );
}

export function ChainOfThoughtContent({ className, ...props }: ComponentProps<typeof CollapsibleContent>) {
  return <CollapsibleContent className={cn('pt-1', className)} {...props} />;
}
