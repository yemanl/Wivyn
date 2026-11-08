import type { VineFactory } from '@wivyn/vine';
import activity from './activity/index.js';
import ask from './ask/index.js';
import burgeon from './burgeon/index.js';
import changes from './changes/index.js';
import conversations from './conversations/index.js';
import graft from './graft/index.js';
import hiraeth from './hiraeth/index.js';
import mcp from './mcp/index.js';
import mien from './mien/index.js';
import { modelsVine } from './models/index.js';
import pins from './pins/index.js';
import plan from './plan/index.js';
import processes from './processes/index.js';
import review from './review/index.js';
import rewind from './rewind/index.js';
import title from './title/index.js';
import task from './task/index.js';
import tendril from './tendril/index.js';
import todo from './todo/index.js';
import vesper from './vesper/index.js';

/**
 * The built-in Vines in install order, which is the order of their prompt sections and tools: Mien comes first, so who
 * Wivyn is opens every prompt, and Hiraeth's memory follows it. Nothing else depends on it: work that needs other Vines
 * running waits for `ready`. The owner turns any of them that is not essential off in `~/.wivyn/vines.json`.
 */
export function builtInVines({ env = process.env }: {
  /** Where Models reads the gateway configuration while `config.json` does not exist. */
  env?: NodeJS.ProcessEnv;
} = {}): VineFactory[] {
  return [mien, hiraeth, vesper, tendril, todo, plan, task, ask, mcp, graft, burgeon, changes, rewind, review, processes, modelsVine({ env }), pins, title, activity, conversations];
}
