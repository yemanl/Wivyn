import type { VineFactory } from '../trellis/vine.js';
import activity from './activity/index.js';
import ask from './ask/index.js';
import burgeon from './burgeon/index.js';
import changes from './changes/index.js';
import conversations from './conversations/index.js';
import graft from './graft/index.js';
import mcp from './mcp/index.js';
import mien from './mien/index.js';
import { modelsVine } from './models/index.js';
import pins from './pins/index.js';
import title from './title/index.js';
import tendril from './tendril/index.js';

/**
 * The built-in Vines in install order. Mien comes first, so who Wivyn is opens every prompt. Conversations comes
 * last: its start resubmits saved messages, so every other built-in has started when runs resume.
 */
export function builtInVines({ env = process.env, title: naming = true }: {
  /** Where Models reads the gateway configuration while `config.json` does not exist. */
  env?: NodeJS.ProcessEnv;
  /** Name new conversations from their first message. */
  title?: boolean;
} = {}): VineFactory[] {
  return [mien, tendril, ask, mcp, graft, burgeon, changes, modelsVine({ env }), pins, ...(naming ? [title] : []), activity, conversations];
}
