import { ActionResultSchema } from '@wivyn/contracts';
import type { ActionClient } from './destination-controller';
import { createActionSession } from './destination-controller';

/** Keep malformed previews unavailable before date rendering or owner decisions. */
export function validateActionResult(value: unknown) {
  const result = ActionResultSchema.parse(value), p = result.proposal;
  if (!Number.isFinite(new Date(p.createdAt).getTime()) || !Number.isFinite(new Date(p.expiresAt).getTime()) || p.expiresAt <= p.createdAt || p.preview.after !== p.content
    || (p.operation === 'create_text' ? p.baseline !== null || p.preview.before !== null : p.baseline === null || p.preview.before === null)) throw new Error('unavailable');
  return result;
}
const sessions = new WeakMap<ActionClient, ReturnType<typeof createActionSession>>();
export function actionSession(client: ActionClient) {
  let session = sessions.get(client);
  if (!session) { session = createActionSession(client, validateActionResult); sessions.set(client, session); }
  return session;
}
