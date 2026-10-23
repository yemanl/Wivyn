import { homedir } from 'node:os';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { createCodingTools } from '@earendil-works/pi-durable/tools';

/** The real computer every conversation gets: `read`, `write`, `edit` and `bash`, ungated (ADR-0014). */
export const tendrilExtension = { ...createCodingTools(), name: 'wivyn.tendril' };

/** Tools run at the conversation's `cwd`; a conversation without one starts in the owner's home directory. */
export function tendrilEnv({ cwd }: { cwd?: string }) {
  return new NodeExecutionEnv({ cwd: cwd ?? homedir() });
}
