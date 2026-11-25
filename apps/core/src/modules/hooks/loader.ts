import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { atomicWriteFile } from '../../runtime/atomic-file.js';
import type { PluginHookEntry } from '../plugins/manifest.js';
import {
  DEFAULT_HOOK_TIMEOUT_MS,
  HookRuleSchema,
  MAX_HOOK_TIMEOUT_MS,
  MIN_HOOK_TIMEOUT_MS,
  type HookEvent,
  type HookRule,
  type HookSource,
  type HooksStateFile,
  type HookType,
  type ResolvedHookRule,
} from './types.js';

const HOOKS_STATE_FILENAME = 'hooks-state.json';

/** Canonical Wivyn tool names mapped to Claude Code & common aliases (case-insensitive). */
const TOOL_ALIAS_GROUPS: readonly (readonly string[])[] = [
  ['read', 'Read', 'ReadFile'],
  ['write', 'Write', 'WriteFile'],
  ['edit', 'Edit', 'MultiEdit', 'EditFile', 'NotebookEdit'],
  ['bash', 'Bash', 'Shell', 'Terminal'],
  ['find', 'Glob', 'Find', 'LS'],
  ['grep', 'Grep', 'Search'],
  ['web_search', 'WebSearch'],
  ['web_fetch', 'WebFetch'],
  ['task', 'Task', 'Agent'],
  ['todo_write', 'TodoWrite'],
  ['ask_owner', 'AskUserQuestion'],
  ['lsp', 'LSP'],
];

const ALIAS_LOOKUP = new Map<string, readonly string[]>();
for (const group of TOOL_ALIAS_GROUPS) {
  for (const alias of group) {
    ALIAS_LOOKUP.set(alias.toLowerCase(), group);
  }
}

export function normalizeHookEvent(raw: string): HookEvent | null {
  if (raw === 'Stop') return 'TurnEnd';
  if (raw === 'PreToolUse' || raw === 'PostToolUse' || raw === 'TurnEnd' || raw === 'PreCompact') {
    return raw;
  }
  return null;
}

export function clampHookTimeoutMs(raw: Record<string, unknown>): number {
  if (typeof raw.timeoutMs === 'number' && Number.isFinite(raw.timeoutMs) && raw.timeoutMs > 0) {
    return Math.min(MAX_HOOK_TIMEOUT_MS, Math.max(MIN_HOOK_TIMEOUT_MS, Math.round(raw.timeoutMs)));
  }
  if (typeof raw.timeout === 'number' && Number.isFinite(raw.timeout) && raw.timeout > 0) {
    return Math.min(MAX_HOOK_TIMEOUT_MS, Math.max(MIN_HOOK_TIMEOUT_MS, Math.round(raw.timeout * 1000)));
  }
  return DEFAULT_HOOK_TIMEOUT_MS;
}

export function expandHookVars(
  text: string,
  vars: { pluginRoot?: string | undefined; projectDir?: string | undefined },
): string {
  return text.replace(
    /\$\{(CLAUDE_PLUGIN_ROOT|WIVYN_PLUGIN_ROOT|CLAUDE_PROJECT_DIR|WIVYN_PROJECT_DIR)\}/g,
    (match, key: string) => {
      if ((key === 'CLAUDE_PLUGIN_ROOT' || key === 'WIVYN_PLUGIN_ROOT') && vars.pluginRoot) {
        return vars.pluginRoot;
      }
      if ((key === 'CLAUDE_PROJECT_DIR' || key === 'WIVYN_PROJECT_DIR') && vars.projectDir) {
        return vars.projectDir;
      }
      return match;
    },
  );
}

/**
 * Match a hook `matcher` (optional regex or pipe list) against a tool or compaction reason.
 * Supports case-insensitive Claude Code aliases such as `Edit|Write|Bash` -> `edit`/`write`/`bash`.
 */
export function matchesHookMatcher(matcher: string | null | undefined, target: string | null | undefined): boolean {
  const trimmed = matcher?.trim() ?? '';
  if (!trimmed || trimmed === '*') return true;
  const candidateBase = target?.trim() ?? '';
  if (!candidateBase) return false;

  const group = ALIAS_LOOKUP.get(candidateBase.toLowerCase());
  const candidates = group ? [candidateBase, ...group] : [candidateBase];

  try {
    const regex = new RegExp(`^(?:${trimmed})$`, 'i');
    return candidates.some(name => regex.test(name));
  } catch {
    const parts = trimmed
      .split('|')
      .map(part => part.trim().toLowerCase())
      .filter(Boolean);
    const lowerCandidates = new Set(candidates.map(name => name.toLowerCase()));
    return parts.some(part => lowerCandidates.has(part));
  }
}

export function computeHookId(input: {
  source: HookSource;
  sourceLabel: string;
  event: HookEvent;
  matcher: string | null;
  type: HookType;
  command: string | null;
  url: string | null;
  index: number;
}): string {
  const payload = JSON.stringify([
    input.source,
    input.sourceLabel,
    input.event,
    input.matcher ?? '',
    input.type,
    input.command ?? '',
    input.url ?? '',
    input.index,
  ]);
  return createHash('sha256').update(payload).digest('hex').slice(0, 16);
}

type DraftHookRule = {
  readonly event: HookEvent;
  readonly matcher: string | null;
  readonly type: HookType;
  readonly command: string | null;
  readonly url: string | null;
  readonly timeoutMs: number;
  readonly source: HookSource;
  readonly sourceLabel: string;
  readonly defaultEnabled: boolean;
  readonly pluginRoot?: string | undefined;
};

function parseSingleHookItem(
  item: Record<string, unknown>,
  event: HookEvent,
  groupMatcher: string | null,
  meta: {
    source: HookSource;
    sourceLabel: string;
    pluginRoot?: string | undefined;
    projectDir?: string | undefined;
  },
): DraftHookRule | null {
  const rawType = typeof item.type === 'string' ? item.type.trim() : '';
  const type: HookType | null =
    rawType === 'command' || (!rawType && typeof item.command === 'string')
      ? 'command'
      : rawType === 'http' || (!rawType && typeof item.url === 'string')
        ? 'http'
        : null;
  if (!type) return null;

  const rawMatcher =
    typeof item.matcher === 'string' && item.matcher.trim() ? item.matcher.trim() : groupMatcher;
  const matcher = rawMatcher ? expandHookVars(rawMatcher, meta).trim() || null : null;
  const timeoutMs = clampHookTimeoutMs(item);
  const defaultEnabled = typeof item.enabled === 'boolean' ? item.enabled : true;

  if (type === 'command') {
    if (typeof item.command !== 'string' || !item.command.trim()) return null;
    const command = expandHookVars(item.command, meta).trim();
    if (!command) return null;
    return {
      event,
      matcher,
      type: 'command',
      command,
      url: null,
      timeoutMs,
      source: meta.source,
      sourceLabel: meta.sourceLabel,
      defaultEnabled,
      ...(meta.pluginRoot ? { pluginRoot: meta.pluginRoot } : {}),
    };
  }

  if (typeof item.url !== 'string' || !item.url.trim()) return null;
  const url = expandHookVars(item.url, meta).trim();
  try {
    const parsedUrl = new URL(url);
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') return null;
  } catch {
    return null;
  }
  return {
    event,
    matcher,
    type: 'http',
    command: null,
    url,
    timeoutMs,
    source: meta.source,
    sourceLabel: meta.sourceLabel,
    defaultEnabled,
    ...(meta.pluginRoot ? { pluginRoot: meta.pluginRoot } : {}),
  };
}

/**
 * Parse a Wivyn or Claude Code `hooks.json` document into normalized rule drafts.
 * Supports nested `{ hooks: { PreToolUse: [{ matcher, hooks: [...] }] } }`, direct event maps,
 * shorthand entries, and flat rule arrays.
 */
export function parseHooksJson(
  raw: unknown,
  meta: {
    source: HookSource;
    sourceLabel: string;
    pluginRoot?: string | undefined;
    projectDir?: string | undefined;
  },
): DraftHookRule[] {
  const drafts: DraftHookRule[] = [];
  if (!raw || typeof raw !== 'object') return drafts;

  const parseFlatList = (list: readonly unknown[]) => {
    for (const item of list) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const obj = item as Record<string, unknown>;
      const event = typeof obj.event === 'string' ? normalizeHookEvent(obj.event) : null;
      if (!event) continue;
      const parsed = parseSingleHookItem(obj, event, null, meta);
      if (parsed) drafts.push(parsed);
    }
  };

  if (Array.isArray(raw)) {
    parseFlatList(raw);
    return drafts;
  }

  const root = raw as Record<string, unknown>;
  if (Array.isArray(root.hooks)) {
    parseFlatList(root.hooks);
    return drafts;
  }
  if (Array.isArray(root.rules)) {
    parseFlatList(root.rules);
    return drafts;
  }

  const eventMap =
    root.hooks && typeof root.hooks === 'object' && !Array.isArray(root.hooks)
      ? (root.hooks as Record<string, unknown>)
      : root;

  for (const [eventKey, groupList] of Object.entries(eventMap)) {
    const event = normalizeHookEvent(eventKey);
    if (!event || !Array.isArray(groupList)) continue;
    for (const group of groupList) {
      if (!group || typeof group !== 'object' || Array.isArray(group)) continue;
      const groupObj = group as Record<string, unknown>;
      const groupMatcher =
        typeof groupObj.matcher === 'string' && groupObj.matcher.trim() ? groupObj.matcher.trim() : null;
      if (Array.isArray(groupObj.hooks)) {
        for (const inner of groupObj.hooks) {
          if (!inner || typeof inner !== 'object' || Array.isArray(inner)) continue;
          const parsed = parseSingleHookItem(inner as Record<string, unknown>, event, groupMatcher, meta);
          if (parsed) drafts.push(parsed);
        }
      } else {
        const parsed = parseSingleHookItem(groupObj, event, groupMatcher, meta);
        if (parsed) drafts.push(parsed);
      }
    }
  }
  return drafts;
}

async function readJsonUnknown(path: string): Promise<unknown | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return null;
  }
}

export async function readHooksState(home: string): Promise<HooksStateFile> {
  const statePath = join(home, HOOKS_STATE_FILENAME);
  try {
    const raw = JSON.parse(await readFile(statePath, 'utf8')) as unknown;
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const obj = raw as { overrides?: unknown };
      if (obj.overrides && typeof obj.overrides === 'object' && !Array.isArray(obj.overrides)) {
        const overrides: Record<string, boolean> = {};
        for (const [key, value] of Object.entries(obj.overrides as Record<string, unknown>)) {
          if (typeof value === 'boolean') overrides[key] = value;
        }
        return { overrides };
      }
    }
  } catch {
    /* default empty state */
  }
  return { overrides: {} };
}

export async function writeHooksState(home: string, state: HooksStateFile): Promise<void> {
  const statePath = join(home, HOOKS_STATE_FILENAME);
  await atomicWriteFile(statePath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
}

function finalizeDrafts(
  drafts: readonly DraftHookRule[],
  overrides: Readonly<Record<string, boolean>>,
): ResolvedHookRule[] {
  const seenCounts = new Map<string, number>();
  return drafts.map(draft => {
    const baseKey = JSON.stringify([
      draft.source,
      draft.sourceLabel,
      draft.event,
      draft.matcher ?? '',
      draft.type,
      draft.command ?? '',
      draft.url ?? '',
    ]);
    const index = seenCounts.get(baseKey) ?? 0;
    seenCounts.set(baseKey, index + 1);
    const id = computeHookId({
      source: draft.source,
      sourceLabel: draft.sourceLabel,
      event: draft.event,
      matcher: draft.matcher,
      type: draft.type,
      command: draft.command,
      url: draft.url,
      index,
    });
    const enabled = id in overrides ? overrides[id]! : draft.defaultEnabled;
    return {
      id,
      event: draft.event,
      matcher: draft.matcher,
      type: draft.type,
      command: draft.command,
      url: draft.url,
      timeoutMs: draft.timeoutMs,
      source: draft.source,
      sourceLabel: draft.sourceLabel,
      enabled,
      ...(draft.pluginRoot ? { pluginRoot: draft.pluginRoot } : {}),
    };
  });
}

export async function loadMergedHooks(options: {
  home: string;
  cwd?: string | undefined;
  pluginHooks?: readonly PluginHookEntry[] | undefined;
}): Promise<ResolvedHookRule[]> {
  const { home, cwd, pluginHooks = [] } = options;
  const globalPath = resolve(home, 'hooks.json');
  const projectPath = cwd ? resolve(cwd, '.wivyn', 'hooks.json') : null;
  const readProject = Boolean(projectPath && projectPath !== globalPath);

  const [globalRaw, projectRaw, state] = await Promise.all([
    readJsonUnknown(globalPath),
    readProject && projectPath ? readJsonUnknown(projectPath) : Promise.resolve(null),
    readHooksState(home),
  ]);

  const drafts: DraftHookRule[] = [];

  if (globalRaw !== null) {
    drafts.push(
      ...parseHooksJson(globalRaw, {
        source: 'global',
        sourceLabel: '~/.wivyn/hooks.json',
        projectDir: cwd,
      }),
    );
  }

  if (readProject && projectRaw !== null && cwd) {
    const projectName = basename(resolve(cwd)) || 'project';
    drafts.push(
      ...parseHooksJson(projectRaw, {
        source: 'project',
        sourceLabel: `${projectName}/.wivyn/hooks.json`,
        projectDir: cwd,
      }),
    );
  }

  for (const entry of pluginHooks) {
    const vars = { pluginRoot: entry.pluginRoot, projectDir: cwd };
    const matcher = entry.matcher ? expandHookVars(entry.matcher, vars).trim() || null : null;
    const command = entry.type === 'command' && entry.command ? expandHookVars(entry.command, vars).trim() : null;
    const url = entry.type === 'http' && entry.url ? expandHookVars(entry.url, vars).trim() : null;
    if (entry.type === 'command' && !command) continue;
    if (entry.type === 'http' && !url) continue;
    drafts.push({
      event: entry.event,
      matcher,
      type: entry.type,
      command,
      url,
      timeoutMs: Math.min(MAX_HOOK_TIMEOUT_MS, Math.max(MIN_HOOK_TIMEOUT_MS, Math.round(entry.timeoutMs))),
      source: 'plugin',
      sourceLabel: `plugin:${entry.plugin}`,
      defaultEnabled: true,
      pluginRoot: entry.pluginRoot,
    });
  }

  return finalizeDrafts(drafts, state.overrides);
}

export function toPublicHookRule(rule: ResolvedHookRule): HookRule {
  return HookRuleSchema.parse({
    id: rule.id,
    event: rule.event,
    matcher: rule.matcher,
    type: rule.type,
    command: rule.command,
    url: rule.url,
    timeoutMs: rule.timeoutMs,
    source: rule.source,
    sourceLabel: rule.sourceLabel,
    enabled: rule.enabled,
  });
}
