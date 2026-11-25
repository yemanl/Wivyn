import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { CompactionTask, type ConversationId } from '@earendil-works/pi-durable';
import { ModuleError, serve } from '@wivyn/protocol';
import { defineModule, hook, section, type ModuleTool } from '../../runtime/module.js';
import { createSerialQueue } from '../../runtime/serial-queue.js';
import type { PluginHookEntry } from '../plugins/manifest.js';
import {
  loadMergedHooks,
  matchesHookMatcher,
  readHooksState,
  toPublicHookRule,
  writeHooksState,
} from './loader.js';
import { executeHookRule, HookRunBuffer } from './runner.js';
import {
  hooksContract,
  type HookEvent,
  type HookExecutionOutcome,
  type HookPayload,
  type HookRule,
  type HookRunRecord,
  type HooksApi,
  type ResolvedHookRule,
} from './types.js';

export type {
  HookEvent,
  HookPayload,
  HookRule,
  HookRunRecord,
  HooksApi,
  HookSource,
  HookType,
  ResolvedHookRule,
} from './types.js';

const MAX_RESULT_SUMMARY_CHARS = 1000;

function buildHooksGuide(home: string): string {
  return [
    `Lifecycle hooks (\`PreToolUse\`, \`PostToolUse\`, \`TurnEnd\`/\`Stop\`, \`PreCompact\`) merge & hot-reload from \`${home}/hooks.json\`, \`<project>/.wivyn/hooks.json\`, and plugin \`hooks/hooks.json\`: \`{"hooks":{"<Event>":[{"matcher":"bash|edit|*","hooks":[{"type":"command","command":"..."}]}]}}\` (or \`type:"http",url\`).`,
    'Matchers accept regex & Claude aliases (`Bash`/`Edit`/`Write`/`Read`). Stdin JSON: `{event,toolName,args,resultSummary,cwd,conversationId}` (env: `WIVYN_HOOK_EVENT`, `WIVYN_PROJECT_DIR`). `PreToolUse` exit 2 or `{"decision":"block","reason"}` blocks; `PostToolUse` `{"additionalContext"}` appends a `[Hook]` note.',
  ].join('\n');
}

async function mtimeKey(path: string | null): Promise<string> {
  if (!path) return 'none';
  const info = await stat(path).catch(() => null);
  return info?.isFile() ? `${info.mtimeMs}:${info.size}` : 'absent';
}

type ToolResult = Awaited<ReturnType<ModuleTool['execute']>>;
type ToolCallApi = Parameters<ModuleTool['execute']>[1];

function readStreamedOutput(call: ToolCallApi): string {
  try {
    return typeof call.retainedOutput === 'function' ? call.retainedOutput().text : '';
  } catch {
    return '';
  }
}

function summarizeToolResult(result: ToolResult, call: ToolCallApi): string {
  const parts = Array.isArray(result.output)
    ? result.output
        .filter((part): part is { type: 'text'; text: string } => part.type === 'text' && typeof part.text === 'string')
        .map(part => part.text)
    : [];
  const joined = (parts.length > 0 ? parts.join('\n') : readStreamedOutput(call)).trim();
  const prefix = result.isError ? '[error] ' : '';
  const combined = `${prefix}${joined}`;
  return combined.length > MAX_RESULT_SUMMARY_CHARS
    ? `${combined.slice(0, MAX_RESULT_SUMMARY_CHARS)}…`
    : combined;
}

function appendContextToResult(result: ToolResult, note: string, call: ToolCallApi): ToolResult {
  // Streaming tools such as `bash` write stdout via `call.output(...)` and return `output: undefined`.
  // Assigning `result.output` would cause Pi Durable's `finalResult()` to drop the retained stream buffer.
  if (result.output === undefined && typeof call.output === 'function') {
    const existing = readStreamedOutput(call);
    const separator = existing.length === 0 ? '' : existing.endsWith('\n') ? '\n' : '\n\n';
    call.output(`${separator}[Hook] ${note}`);
    return result;
  }
  const output = Array.isArray(result.output) ? [...result.output] : [];
  const firstTextIdx = output.findIndex(part => part.type === 'text' && typeof part.text === 'string');
  if (firstTextIdx >= 0) {
    const current = output[firstTextIdx]!;
    if (current.type === 'text') {
      output[firstTextIdx] = { ...current, text: `${current.text}\n\n[Hook] ${note}` };
    }
  } else {
    output.push({ type: 'text', text: `[Hook] ${note}` });
  }
  return { ...result, output };
}

/**
 * Deterministic Lifecycle Hooks: runs user- and plugin-defined `command` and `http` hooks on
 * `PreToolUse`, `PostToolUse`, `TurnEnd`, and `PreCompact` events.
 *
 * Install order: register BEFORE `changes` (and therefore also before `pulse`) in `apps/core/src/modules/index.ts`.
 * `resolveAgent` applies wraps in install order, so `changes` wraps `hooks` (`changes(hooks(tool))`), ensuring
 * `PostToolUse` formatters run inside `changes`'s path locks BEFORE `changes` captures `postState`, and
 * `CompactionTask.beforeCompact` runs observationally BEFORE `pulse.beforeCompact` returns its summary.
 */
export default defineModule(ctx => {
  const { home } = ctx;
  const runBuffer = new HookRunBuffer();
  const stateQueue = createSerialQueue();
  const knownCwds = new Set<string>();
  const rulesCache = new Map<string, { stamp: string; rules: readonly ResolvedHookRule[] }>();
  const pluginHooksCache = new Map<string, readonly PluginHookEntry[]>();
  const wasWorking = new Map<string, boolean>();
  let reloadEpoch = 0;
  let stopped = false;
  let unsubscribeWorking: (() => void) | undefined;

  async function getPluginHooks(cwd?: string): Promise<readonly PluginHookEntry[]> {
    if (!ctx.has('plugins')) return [];
    const cacheKey = `${reloadEpoch}:${cwd ?? ''}`;
    const cached = pluginHooksCache.get(cacheKey);
    if (cached) return cached;
    const loaded = await ctx
      .use('plugins')
      .getEnabledHooks(cwd)
      .catch(() => [] as readonly PluginHookEntry[]);
    pluginHooksCache.set(cacheKey, loaded);
    return loaded;
  }

  async function loadRules(cwd?: string, force = false): Promise<readonly ResolvedHookRule[]> {
    const normalizedCwd = cwd?.trim() ? resolve(cwd.trim()) : undefined;
    if (normalizedCwd) knownCwds.add(normalizedCwd);

    const globalPath = resolve(home, 'hooks.json');
    const projectPath = normalizedCwd ? resolve(normalizedCwd, '.wivyn', 'hooks.json') : null;
    const statePath = join(home, 'hooks-state.json');

    const [globalStamp, projectStamp, stateStamp] = await Promise.all([
      mtimeKey(globalPath),
      mtimeKey(projectPath),
      mtimeKey(statePath),
    ]);
    const cacheKey = normalizedCwd ?? '';
    const stamp = `${reloadEpoch}|${globalStamp}|${projectStamp}|${stateStamp}`;

    if (!force) {
      const hit = rulesCache.get(cacheKey);
      if (hit && hit.stamp === stamp) return hit.rules;
    }

    const pluginHooks = await getPluginHooks(normalizedCwd);
    const rules = await loadMergedHooks({ home, cwd: normalizedCwd, pluginHooks });
    rulesCache.set(cacheKey, { stamp, rules });
    return rules;
  }

  async function matchingEnabledRules(
    event: HookEvent,
    target: string | null | undefined,
    cwd?: string,
  ): Promise<readonly ResolvedHookRule[]> {
    const rules = await loadRules(cwd);
    return rules.filter(
      rule => rule.enabled && rule.event === event && matchesHookMatcher(rule.matcher, target),
    );
  }

  async function runAndRecord(rule: ResolvedHookRule, payload: HookPayload): Promise<HookExecutionOutcome> {
    const outcome = await executeHookRule(rule, payload, ctx.now);
    runBuffer.push(outcome.record);
    if (!stopped) ctx.emit('ran', outcome.record);
    return outcome;
  }

  async function resolveConversationId(nativeId: ConversationId): Promise<string | null> {
    if (!ctx.has('conversations')) return null;
    return (await ctx.use('conversations').idOf(nativeId).catch(() => undefined)) ?? null;
  }

  async function resolveConversationCwd(conversationId: string | null): Promise<string> {
    if (conversationId && ctx.has('conversations')) {
      const list = await ctx
        .use('conversations')
        .workspaces()
        .catch(() => []);
      const found = list.find(item => item.conversationId === conversationId);
      if (found?.project?.cwd) return found.project.cwd;
    }
    return homedir();
  }

  async function findRuleById(id: string, cwd?: string): Promise<ResolvedHookRule | undefined> {
    const direct = (await loadRules(cwd)).find(rule => rule.id === id);
    if (direct) return direct;
    if (!cwd) {
      for (const knownCwd of knownCwds) {
        const found = (await loadRules(knownCwd)).find(rule => rule.id === id);
        if (found) return found;
      }
    }
    return undefined;
  }

  function wrapTool(tool: ModuleTool): ModuleTool {
    if (tool.waitsOnOwner) return tool;
    return {
      ...tool,
      async execute(args, call, callCtx) {
        const cwd = call.env?.cwd ?? homedir();
        const preRules = await matchingEnabledRules('PreToolUse', tool.name, cwd);
        const argObj = args && typeof args === 'object' ? (args as Record<string, unknown>) : {};
        let conversationId: string | null | undefined;
        const getConversationId = async () => {
          if (conversationId === undefined) {
            conversationId = await resolveConversationId(call.conversationId);
          }
          return conversationId;
        };

        for (const rule of preRules) {
          const outcome = await runAndRecord(rule, {
            event: 'PreToolUse',
            toolName: tool.name,
            args: argObj,
            resultSummary: null,
            cwd,
            conversationId: await getConversationId(),
          });
          if (outcome.blocked) {
            const reason = outcome.reason || 'Blocked by PreToolUse hook';
            return {
              isError: true,
              output: [{ type: 'text', text: `Hook blocked ${tool.name}: ${reason}` }],
            };
          }
        }

        const result = await tool.execute(args, call, callCtx);

        const postRules = await matchingEnabledRules('PostToolUse', tool.name, cwd);
        if (postRules.length === 0) return result;

        const summary = summarizeToolResult(result, call);
        const notes: string[] = [];
        for (const rule of postRules) {
          const outcome = await runAndRecord(rule, {
            event: 'PostToolUse',
            toolName: tool.name,
            args: argObj,
            resultSummary: summary,
            cwd,
            conversationId: await getConversationId(),
          });
          if (outcome.additionalContext) notes.push(outcome.additionalContext);
        }

        return notes.length > 0 ? appendContextToResult(result, notes.join('\n'), call) : result;
      },
    };
  }

  async function reload(cwd?: string): Promise<HookRule[]> {
    reloadEpoch += 1;
    rulesCache.clear();
    pluginHooksCache.clear();
    const rules = await loadRules(cwd, true);
    if (!stopped) ctx.emit('changed', {});
    return rules.map(toPublicHookRule);
  }

  async function setEnabled(id: string, enabled: boolean, cwd?: string): Promise<HookRule> {
    return stateQueue(async () => {
      const target = await findRuleById(id, cwd);
      if (!target) throw new ModuleError('unknown_hook');
      const state = await readHooksState(home);
      state.overrides[id] = enabled;
      await writeHooksState(home, state);
      rulesCache.clear();
      const updated: ResolvedHookRule = { ...target, enabled };
      if (!stopped) ctx.emit('changed', {});
      return toPublicHookRule(updated);
    });
  }

  async function testHook(id: string, cwd?: string, toolName?: string): Promise<HookRunRecord> {
    const target = await findRuleById(id, cwd);
    if (!target) throw new ModuleError('unknown_hook');
    const effectiveCwd = cwd?.trim() ? resolve(cwd.trim()) : homedir();
    const inferredTool =
      toolName?.trim() ||
      (target.event === 'PreToolUse' || target.event === 'PostToolUse' ? 'bash' : null);
    const outcome = await runAndRecord(target, {
      event: target.event,
      toolName: inferredTool,
      args: { test: true },
      resultSummary: target.event === 'PostToolUse' ? 'hook test output' : null,
      cwd: effectiveCwd,
      conversationId: null,
    });
    return outcome.record;
  }

  const api: HooksApi = {
    async list(cwd?: string) {
      const rules = await loadRules(cwd);
      return rules.map(toPublicHookRule);
    },
    reload,
    recentRuns: (limit?: number) => runBuffer.list(limit),
  };

  return {
    name: 'hooks',
    description:
      'Deterministic lifecycle hooks (PreToolUse, PostToolUse, TurnEnd, PreCompact) from global, project, and plugin hooks.json.',
    api,
    sections: [section('hooks', () => buildHooksGuide(home))],
    wraps: [{ all: true, wrap: wrapTool }],
    hooks: [
      hook(CompactionTask, {
        beforeCompact: async (compaction, compactionApi) => {
          try {
            const conversationId = await resolveConversationId(compactionApi.conversationId);
            const cwd = await resolveConversationCwd(conversationId);
            const rules = await matchingEnabledRules('PreCompact', compaction.reason, cwd);
            for (const rule of rules) {
              await runAndRecord(rule, {
                event: 'PreCompact',
                toolName: compaction.reason ?? null,
                args: {
                  reason: compaction.reason,
                  entryCount: compaction.entries.length,
                  messageCount: compaction.messages.length,
                },
                resultSummary: null,
                cwd,
                conversationId,
              });
            }
          } catch {
            // Strictly observational: never fail compaction or interfere with pulse's beforeCompact.
          }
          return undefined;
        },
      }),
    ],
    methods: serve(hooksContract, {
      list: async ({ cwd }) => (await loadRules(cwd)).map(toPublicHookRule),
      recentRuns: async ({ limit }) => runBuffer.list(limit),
      setEnabled: ({ id, enabled, cwd }) => setEnabled(id, enabled, cwd),
      test: ({ id, cwd, toolName }) => testHook(id, cwd, toolName),
      reload: ({ cwd }) => reload(cwd),
    }),
    async ready() {
      await loadRules().catch(() => {});
      if (ctx.has('conversations')) {
        unsubscribeWorking = ctx.use('conversations').onWorking((conversationId, working, activity) => {
          if (stopped) return;
          if (activity?.origin === 'pulse') return;
          const prev = wasWorking.get(conversationId) ?? false;
          wasWorking.set(conversationId, working);
          if (!prev || working) return;
          void (async () => {
            const cwd = await resolveConversationCwd(conversationId);
            const rules = await matchingEnabledRules('TurnEnd', null, cwd);
            for (const rule of rules) {
              if (stopped) break;
              await runAndRecord(rule, {
                event: 'TurnEnd',
                toolName: null,
                args: null,
                resultSummary: null,
                cwd,
                conversationId,
              });
            }
          })().catch(() => {});
        });
      }
    },
    stop() {
      stopped = true;
      unsubscribeWorking?.();
      unsubscribeWorking = undefined;
    },
  };
});
