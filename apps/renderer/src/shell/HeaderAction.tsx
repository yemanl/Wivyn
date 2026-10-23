import type { ComponentProps, Ref } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

/** One quiet icon button for the main header; the label is both its accessible name and its tooltip. */
export function HeaderAction({ label, icon: Icon, ref, ...props }: Omit<ComponentProps<typeof Button>, 'children'> & { label: string; icon: LucideIcon; ref?: Ref<HTMLButtonElement> }) {
  return <Tooltip>
    <TooltipTrigger asChild>
      <Button ref={ref} type="button" variant="ghost" size="icon-sm" aria-label={label} className="text-subtle-foreground hover:text-foreground" {...props}><Icon aria-hidden="true" /></Button>
    </TooltipTrigger>
    <TooltipContent side="bottom">{label}</TooltipContent>
  </Tooltip>;
}
