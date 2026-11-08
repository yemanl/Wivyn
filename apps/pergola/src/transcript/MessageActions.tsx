import type { ComponentProps } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useMessageActions } from '@/vines/registry';
import type { MessageActionProps } from '@/vines/types';

/** What the running Vines offer on one of the owner's messages, under its bubble. */
export function MessageActions(props: MessageActionProps) {
  const actions = useMessageActions();
  if (!actions.length) return null;
  return <div className="flex w-full flex-wrap justify-end gap-1">{actions.map(({ id, Action }) => <Action key={id} {...props} />)}</div>;
}

/** A message action's trigger: quiet, and shown only while the message is hovered or the trigger focused. */
export function MessageActionButton({ className, ...props }: ComponentProps<typeof Button>) {
  return <Button type="button" variant="ghost" size="xs" className={cn('text-subtle-foreground opacity-0 transition-opacity duration-120 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100', className)} {...props} />;
}
