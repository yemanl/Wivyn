import React from 'react';
import { Confirmation } from './ai-elements/confirmation';
import { cn } from '../lib/utils';

/** Native controllers own consent and outcomes; the library provides presentation only. */
export function OwnerConfirmation({ approvalId, source, pending = true, tone, className, children, ...props }: React.ComponentProps<'section'> & {
  approvalId: string; source: string; pending?: boolean; tone?: 'risk' | 'expired' | undefined;
}) {
  return <section {...props} className={cn('owner-confirmation group/confirmation min-w-0', className)} data-confirmation-tone={tone}>
    <Confirmation approval={{ id: approvalId }} state={pending ? 'approval-requested' : 'approval-responded'} role="presentation"
      className="owner-confirmation-card flex flex-col gap-3 rounded-xl border bg-card p-5 text-card-foreground [overflow-wrap:anywhere] group-data-[confirmation-tone]/confirmation:border-destructive/40 [&_h2]:text-[15px] [&_h3]:text-[15px] [&_h3]:font-semibold">
      <div className="confirmation-source w-fit rounded-md bg-secondary px-2 py-0.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase group-data-[confirmation-tone]/confirmation:bg-destructive/10 group-data-[confirmation-tone]/confirmation:text-destructive">{source}</div>
      {children}
    </Confirmation>
  </section>;
}

/** The answers row at the foot of every confirmation card. */
export const confirmationAnswers = 'confirmation-answers flex flex-wrap items-center gap-2 border-t pt-4 [&>div]:basis-full [&>p]:basis-full';
