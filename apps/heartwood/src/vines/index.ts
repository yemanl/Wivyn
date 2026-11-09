import type { VineFactory } from '@wivyn/vine';
import activity from './activity/index.js';
import ask from './ask/index.js';
import conversations from './conversations/index.js';
import graft from './graft/index.js';
import hiraeth from './hiraeth/index.js';
import mcp from './mcp/index.js';
import mien from './mien/index.js';
import { modelsVine } from './models/index.js';
import pins from './pins/index.js';
import plan from './plan/index.js';
import processes from './processes/index.js';
import title from './title/index.js';
import tendril from './tendril/index.js';
import todo from './todo/index.js';
import web from './web/index.js';

/**
 * The core modules in install order, which is the order of their prompt sections and tools: Mien comes first, so who
 * Wivyn is opens every prompt, and Hiraeth's memory follows it. Nothing else depends on it: work that needs other
 * modules running waits for `ready`.
 */
export function builtInVines({ env = process.env }: {
  /** Where Models reads the gateway configuration while `config.json` does not exist. */
  env?: NodeJS.ProcessEnv;
} = {}): VineFactory[] {
  return [mien, hiraeth, tendril, todo, plan, ask, mcp, web, graft, processes, modelsVine({ env }), pins, title, activity, conversations];
}
