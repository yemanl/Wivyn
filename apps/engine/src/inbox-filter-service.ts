import { InboxFilteredRequestSchema, ProactiveErrorSchema, validateInboxFilteredReply } from '@wivyn/contracts';
import type { InboxFilteredReply } from '@wivyn/contracts';
import type { InboxModule } from './proactive-contracts/ports.js';
type PrivateInboxReader = { proactive: { check(write: boolean): void; inbox(): Pick<InboxModule, 'filteredPage'> } };

/** A private read projection; no admission, wake, decision or provider work. */
export async function inboxFilteredRequest(agent: PrivateInboxReader | undefined, raw: unknown): Promise<InboxFilteredReply> {
  const request = InboxFilteredRequestSchema.parse(raw);
  const base = { schemaVersion: 10 as const, id: request.id };
  try {
    if (!agent) throw new Error();
    agent.proactive.check(false);
    const value = await agent.proactive.inbox().filteredPage(request.input);
    return validateInboxFilteredReply({ ...base, kind: 'inbox_page_filtered', value }, request);
  } catch (error) {
    const code = ProactiveErrorSchema.safeParse((error as { code?: unknown })?.code);
    return { ...base, kind: 'error', code: code.success ? code.data : 'runtime_unavailable' };
  }
}
