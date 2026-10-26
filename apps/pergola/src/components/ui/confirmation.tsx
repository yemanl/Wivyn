import { createContext, useContext, type ComponentProps, type ReactNode } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

// AI Elements `confirmation`, trimmed: the card follows Wivyn's own status instead of the AI SDK
// tool state, and only an open (pending) confirmation shows its request and answers.
const OpenContext = createContext<boolean | null>(null);

function useOpen() {
  const open = useContext(OpenContext);
  if (open === null) throw new Error('Confirmation parts must be used within Confirmation');
  return open;
}

export type ConfirmationProps = ComponentProps<typeof Alert> & { open: boolean };

export function Confirmation({ className, open, ...props }: ConfirmationProps) {
  return (
    <OpenContext.Provider value={open}>
      {/* A card the owner reads at their pace, not an interruption: group, not alert. */}
      <Alert role="group" className={cn('flex flex-col gap-3 rounded-2xl border-line-2 bg-surface p-4 shadow-card', className)} {...props} />
    </OpenContext.Provider>
  );
}

export const ConfirmationTitle = ({ className, ...props }: ComponentProps<typeof AlertTitle>) => (
  <AlertTitle className={cn('text-[15px] leading-6 text-foreground', className)} {...props} />
);

export const ConfirmationDescription = ({ className, ...props }: ComponentProps<typeof AlertDescription>) => (
  <AlertDescription className={cn('text-pretty', className)} {...props} />
);

export function ConfirmationRequest({ children }: { children?: ReactNode }) {
  return useOpen() ? children : null;
}

export function ConfirmationActions({ className, ...props }: ComponentProps<'div'>) {
  if (!useOpen()) return null;
  return <div className={cn('flex items-center justify-end gap-2', className)} {...props} />;
}

export const ConfirmationAction = ({ className, ...props }: ComponentProps<typeof Button>) => (
  <Button className={cn('h-[34px] px-3.5 text-sm', className)} type="button" {...props} />
);
