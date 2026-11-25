import { expandPluginVars, type PluginVarMap } from './components.js';

export type PluginHookEvent = 'PreToolUse' | 'PostToolUse' | 'TurnEnd' | 'PreCompact';

export type PluginHookEntry = {
  readonly event: PluginHookEvent;
  readonly matcher?: string | undefined;
  readonly type: 'command' | 'http';
  readonly command?: string | undefined;
  readonly url?: string | undefined;
  readonly timeoutMs: number;
  readonly plugin: string;
  readonly pluginDisplayName: string;
  readonly pluginRoot: string;
  readonly sourceFile: string;
};

const DEFAULT_HOOK_TIMEOUT_MS = 15_000;
const MIN_HOOK_TIMEOUT_MS = 100;
const MAX_HOOK_TIMEOUT_MS = 120_000;

function normalizeHookEvent(raw: string): PluginHookEvent | null {
  if (raw === 'Stop') return 'TurnEnd';
  if (raw === 'PreToolUse' || raw === 'PostToolUse' || raw === 'TurnEnd' || raw === 'PreCompact') {
    return raw;
  }
  return null;
}

function resolveHookTimeoutMs(raw: Record<string, unknown>): number {
  if (typeof raw.timeoutMs === 'number' && Number.isFinite(raw.timeoutMs) && raw.timeoutMs > 0) {
    return Math.min(MAX_HOOK_TIMEOUT_MS, Math.max(MIN_HOOK_TIMEOUT_MS, Math.round(raw.timeoutMs)));
  }
  if (typeof raw.timeout === 'number' && Number.isFinite(raw.timeout) && raw.timeout > 0) {
    return Math.min(MAX_HOOK_TIMEOUT_MS, Math.max(MIN_HOOK_TIMEOUT_MS, Math.round(raw.timeout * 1000)));
  }
  return DEFAULT_HOOK_TIMEOUT_MS;
}

function parsePluginHookItem(
  item: Record<string, unknown>,
  event: PluginHookEvent,
  matcher: string | undefined,
  meta: { plugin: string; pluginDisplayName: string; pluginRoot: string; sourceFile: string },
  vars: PluginVarMap,
): PluginHookEntry | null {
  const rawType = typeof item.type === 'string' ? item.type.trim() : '';
  const type: 'command' | 'http' | null =
    rawType === 'command' || (!rawType && typeof item.command === 'string')
      ? 'command'
      : rawType === 'http' || (!rawType && typeof item.url === 'string')
        ? 'http'
        : null;
  if (!type) return null;

  const itemMatcher = typeof item.matcher === 'string' && item.matcher.trim() ? item.matcher.trim() : matcher;
  const expandedMatcher = itemMatcher ? expandPluginVars(itemMatcher, vars).trim() : undefined;
  const timeoutMs = resolveHookTimeoutMs(item);

  if (type === 'command') {
    if (typeof item.command !== 'string' || !item.command.trim()) return null;
    const command = expandPluginVars(item.command, vars).trim();
    if (!command) return null;
    return {
      event,
      ...(expandedMatcher ? { matcher: expandedMatcher } : {}),
      type: 'command',
      command,
      timeoutMs,
      ...meta,
    };
  }

  if (typeof item.url !== 'string' || !item.url.trim()) return null;
  const url = expandPluginVars(item.url, vars).trim();
  try {
    const parsedUrl = new URL(url);
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') return null;
  } catch {
    return null;
  }
  return {
    event,
    ...(expandedMatcher ? { matcher: expandedMatcher } : {}),
    type: 'http',
    url,
    timeoutMs,
    ...meta,
  };
}

export function parsePluginHooksPayload(
  raw: unknown,
  meta: { plugin: string; pluginDisplayName: string; pluginRoot: string; sourceFile: string },
  vars: PluginVarMap,
): PluginHookEntry[] {
  const entries: PluginHookEntry[] = [];
  if (!raw || typeof raw !== 'object') return entries;

  const parseFlatList = (list: readonly unknown[]) => {
    for (const item of list) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const obj = item as Record<string, unknown>;
      const event = typeof obj.event === 'string' ? normalizeHookEvent(obj.event) : null;
      if (!event) continue;
      const parsed = parsePluginHookItem(obj, event, undefined, meta, vars);
      if (parsed) entries.push(parsed);
    }
  };

  if (Array.isArray(raw)) {
    parseFlatList(raw);
    return entries;
  }

  const root = raw as Record<string, unknown>;
  if (Array.isArray(root.hooks)) {
    parseFlatList(root.hooks);
    return entries;
  }
  if (Array.isArray(root.rules)) {
    parseFlatList(root.rules);
    return entries;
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
      const matcher =
        typeof groupObj.matcher === 'string' && groupObj.matcher.trim() ? groupObj.matcher.trim() : undefined;
      if (Array.isArray(groupObj.hooks)) {
        for (const inner of groupObj.hooks) {
          if (!inner || typeof inner !== 'object' || Array.isArray(inner)) continue;
          const parsed = parsePluginHookItem(inner as Record<string, unknown>, event, matcher, meta, vars);
          if (parsed) entries.push(parsed);
        }
      } else {
        const parsed = parsePluginHookItem(groupObj, event, matcher, meta, vars);
        if (parsed) entries.push(parsed);
      }
    }
  }
  return entries;
}
