import type { ModuleFactory } from '../runtime/module.js';
import activity from './activity/index.js';
import ask from './ask/index.js';
import automations from './automations/index.js';
import changes from './changes/index.js';
import channels from './channels/index.js';
import conversations from './conversations/index.js';
import skills from './skills/index.js';
import memory from './memory/index.js';
import mcp from './mcp/index.js';
import context from './context/index.js';
import hooks from './hooks/index.js';
import { modelsModule } from './models/index.js';
import notifications from './notifications/index.js';
import observability from './observability/index.js';
import pins from './pins/index.js';
import plan from './plan/index.js';
import processes from './processes/index.js';
import rewind from './rewind/index.js';
import schedule from './schedule/index.js';
import task from './task/index.js';
import title from './title/index.js';
import tools from './tools/index.js';
import todo from './todo/index.js';
import web from './web/index.js';
import proactivity from './proactivity/index.js';
import pulse from './pulse/index.js';
import emotion from './emotion/index.js';
import featureMap from './feature-map/index.js';
import self from './self/index.js';

export const BUILT_IN_MODULE_NAMES = [
  'context', 'memory', 'tools', 'hooks', 'todo', 'plan', 'ask', 'task', 'changes', 'rewind',
  'mcp', 'web', 'skills', 'feature-map', 'processes', 'models', 'pins', 'title', 'notifications',
  'activity', 'observability', 'emotion', 'self', 'pulse', 'proactivity', 'schedule', 'automations', 'channels', 'conversations',
] as const;

export const REQUIRED_EVAL_MODULES = ['conversations', 'models', 'tools'] as const;

/**
 * The core modules in install order, which is the order of their prompt sections and tools: Context comes first, so who
 * Wivyn is opens every prompt, and Memory's memory follows it. Nothing else depends on it: work that needs other
 * modules running waits for `ready`.
 */
export function builtInModules({ env = process.env }: {
  /** Where Models reads the gateway configuration while `config.json` does not exist. */
  env?: NodeJS.ProcessEnv;
} = {}): ModuleFactory[] {
  return [
    context, memory, tools, hooks, todo, plan, ask, task, changes, rewind,
    mcp, web, skills, featureMap, processes, modelsModule({ env }), pins, title, notifications,
    activity, observability, emotion, self, pulse, proactivity, schedule, automations, channels, conversations,
  ];
}
