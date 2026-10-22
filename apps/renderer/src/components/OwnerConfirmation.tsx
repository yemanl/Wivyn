import React from 'react';
import { Confirmation } from './ai-elements/confirmation';
import { cn } from '../lib/utils';

/** Native controllers own consent and outcomes; the library provides presentation only. */
export function OwnerConfirmation({ approvalId, source, pending = true, tone, className, children, ...props }: React.ComponentProps<'section'> & {
  approvalId: string; source: string; pending?: boolean; tone?: 'risk' | 'expired' | undefined;
}) {
  return <section {...props} className={cn('owner-confirmation', className)} data-confirmation-tone={tone}>
    <Confirmation approval={{ id: approvalId }} state={pending ? 'approval-requested' : 'approval-responded'} role="presentation" className="owner-confirmation-card">
      <div className="confirmation-source">{source}</div>
      {children}
    </Confirmation>
  </section>;
}
