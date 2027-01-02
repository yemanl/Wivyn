import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { CompactionTask, type ConversationId, type ToolExecutionResult } from '@earendil-works/pi-durable';
import { ModuleError, serve } from '@wivyn/protocol';
import { defineModule, hook, section, type ModuleTool } from '../../runtime/module.js';
import { createSerialQueue } from '../../runtime/serial-queue.js';
import {
  type HookLoadError,
  loadMergedHooksWithDiagnostics,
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
  type ResolvedHookRule,
} from './types.js';

export type {
  HookEvent,
  HookPayload,
  HookRule,
  HookRunRecord,
  HookSource,
  HookType,
  ResolvedHookRule,
} from './types.js';

const MAX_RESULT_SUMMARY_CHARS = 1000;

function formatActiveHooksSummary(home: string, active: readonly ResolvedHookRule[]): string | undefined {
  if (active.length === 0) return undefined;
  const events = [...new Set(active.map(rule => rule.event))].join(', ');
  return `Active lifecycle hooks: ${active.length} enabled (${events}) from ${home}/hooks.json and project .wivyn/hooks.json; PreToolUse hooks may block a call and PostToolUse hooks may append a [Hook] note.`;
}

async function mtimeKey(path: string | null): Promise<string> {
  if (!path) return 'none';
  const info = await stat(path).catch(() => null);
  return info?.isFile() ? `${info.mtimeMs}:${info.size}` : 'absent';
}

type ToolResult = ToolExecutionResult;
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
 * Deterministic Lifecycle Hooks: runs user-defined `command` and `http` hooks on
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
  const rulesCache = new Map<
    string,
    { stamp: string; rules: readonly ResolvedHookRule[]; errors: readonly HookLoadError[] }
  >();
  const wasWorking = new Map<string, boolean>();
  let reloadEpoch = 0;
  let stopped = false;
  let unsubscribeWorking: (() => void) | undefined;

  async function loadRulesResult(
    cwd?: string,
    force = false,
  ): Promise<{ rules: readonly ResolvedHookRule[]; errors: readonly HookLoadError[] }> {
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
      if (hit && hit.stamp === stamp) return { rules: hit.rules, errors: hit.errors };
    }

    const result = await loadMergedHooksWithDiagnostics({ home, cwd: normalizedCwd });
    rulesCache.set(cacheKey, { stamp, rules: result.rules, errors: result.errors });
    return result;
  }

  async function loadRules(cwd?: string, force = false): Promise<readonly ResolvedHookRule[]> {
    return (await loadRulesResult(cwd, force)).rules;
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
    const outcome = await executeHookRule(rule, payload, ctx.now, ctx.has('mcp') ? text => ctx.use('mcp').redactText(text) : undefined);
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
        .workspaces({ includeChildren: true })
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
        if (result.kind === 'sleep' || result.kind === 'wait') return result;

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
    const { rules, errors } = await loadRulesResult(cwd, true);
    if (!stopped) ctx.emit('changed', {});
    if (errors.length > 0) throw new ModuleError('invalid_hooks_json');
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

  return {
    name: 'hooks',
    description:
      'Deterministic lifecycle hooks (PreToolUse, PostToolUse, TurnEnd, PreCompact) from global and project hooks.json.',
    sections: [
      section('hooks', async input => {
        if (ctx.has('conversations') && input?.conversationId !== undefined) {
          const conversations = ctx.use('conversations');
          const [selfId, rootId] = await Promise.all([
            conversations.idOf(input.conversationId),
            conversations.rootOf(input.conversationId),
          ]);
          if (selfId && rootId && selfId !== rootId) return undefined;
        }
        const { rules } = await loadRulesResult(input?.env?.cwd);
        return formatActiveHooksSummary(home, rules.filter(rule => rule.enabled));
      }),
    ],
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
      list: async ({ cwd }) => {
        const { rules, errors } = await loadRulesResult(cwd);
        if (errors.length > 0) throw new ModuleError('invalid_hooks_json');
        return rules.map(toPublicHookRule);
      },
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
