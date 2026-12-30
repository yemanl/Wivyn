import { SUBAGENT_LIMITS } from '@wivyn/protocol';

export const ROOT_AGENT_PATH = '/root';
const TASK_NAME_PATTERN = /^[a-z0-9_]+$/;
const RESERVED_TASK_NAMES = new Set(['root', '.', '..']);

export type PathValidationResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly error: string };

/**
 * Validates a V2 `task_name`: lowercase ASCII letters, digits, and underscores only;
 * rejects `root`, `.`, `..`, `/`, whitespace, empty strings, and overly long names.
 */
export function validateTaskName(raw: string): PathValidationResult {
  if (!raw) {
    return { ok: false, error: '`task_name` must be a non-empty string.' };
  }
  if (raw !== raw.trim() || /\s/.test(raw)) {
    return {
      ok: false,
      error: '`task_name` must not contain whitespace; use lowercase letters, digits, and underscores (`[a-z0-9_]+`).',
    };
  }
  const name = raw;
  if (name.length > SUBAGENT_LIMITS.taskNameMaxLength) {
    return {
      ok: false,
      error: `\`task_name\` must be at most ${SUBAGENT_LIMITS.taskNameMaxLength} characters.`,
    };
  }
  if (name.includes('/')) {
    return { ok: false, error: '`task_name` must not contain `/`. Use a single segment name.' };
  }
  if (RESERVED_TASK_NAMES.has(name)) {
    return { ok: false, error: `\`task_name\` "${name}" is reserved.` };
  }
  if (!TASK_NAME_PATTERN.test(name)) {
    return {
      ok: false,
      error: '`task_name` must contain only lowercase letters, digits, and underscores (`[a-z0-9_]+`).',
    };
  }
  return { ok: true, value: name };
}

/** Joins a validated parent agent path and task name into a canonical hierarchical path. */
export function joinAgentPath(parentPath: string, taskName: string): string {
  const normalizedParent = normalizeCanonicalPath(parentPath);
  return `${normalizedParent}/${taskName}`;
}

export function normalizeCanonicalPath(path: string): string {
  const trimmed = path.trim().replace(/\/+$/, '');
  return trimmed || ROOT_AGENT_PATH;
}

/** Returns the parent path of `agentPath`, or `null` for `/root`. */
export function parentPathOf(agentPath: string): string | null {
  const normalized = normalizeCanonicalPath(agentPath);
  if (normalized === ROOT_AGENT_PATH) return null;
  const idx = normalized.lastIndexOf('/');
  return idx <= 0 ? ROOT_AGENT_PATH : normalized.slice(0, idx);
}

/** Returns the final segment (`task_name`) of `agentPath`, or `'root'` for `/root`. */
export function taskNameOf(agentPath: string): string {
  const normalized = normalizeCanonicalPath(agentPath);
  if (normalized === ROOT_AGENT_PATH) return 'root';
  const idx = normalized.lastIndexOf('/');
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

/** Depth of an agent path (`/root` = 0, `/root/a` = 1, `/root/a/b` = 2). */
export function depthOfAgentPath(agentPath: string): number {
  const normalized = normalizeCanonicalPath(agentPath);
  if (normalized === ROOT_AGENT_PATH) return 0;
  return normalized.split('/').filter(Boolean).length - 1;
}

/**
 * Resolves a target path relative to `callerPath` (absolute paths must begin with `/root`).
 * Rejects empty segments, `.` / `..`, invalid characters, or paths outside `/root`.
 */
export function resolveAgentTargetPath(
  callerPath: string,
  rawTarget: string,
): PathValidationResult {
  const target = rawTarget.trim();
  if (!target) {
    return { ok: false, error: '`target` must be a non-empty agent path or name.' };
  }
  if (target.length > SUBAGENT_LIMITS.agentPathMaxLength) {
    return {
      ok: false,
      error: `\`target\` exceeds maximum length (${SUBAGENT_LIMITS.agentPathMaxLength}).`,
    };
  }

  const normalizedCaller = normalizeCanonicalPath(callerPath);
  if (target === ROOT_AGENT_PATH || target === `${ROOT_AGENT_PATH}/`) {
    return { ok: true, value: ROOT_AGENT_PATH };
  }

  let segments: string[];
  if (target.startsWith('/')) {
    if (!target.startsWith(`${ROOT_AGENT_PATH}/`)) {
      return {
        ok: false,
        error: `Absolute agent path "${target}" must start with "${ROOT_AGENT_PATH}".`,
      };
    }
    const rest = target.slice(`${ROOT_AGENT_PATH}/`.length);
    if (!rest || rest.endsWith('/')) {
      return { ok: false, error: `Invalid agent path "${target}".` };
    }
    segments = rest.split('/');
  } else {
    if (target.endsWith('/')) {
      return { ok: false, error: `Invalid relative agent path "${target}".` };
    }
    const relativeSegments = target.split('/');
    const callerPrefix =
      normalizedCaller === ROOT_AGENT_PATH
        ? []
        : normalizedCaller.slice(`${ROOT_AGENT_PATH}/`.length).split('/');
    segments = [...callerPrefix, ...relativeSegments];
  }

  const validatedSegments: string[] = [];
  for (const segment of segments) {
    const checked = validateTaskName(segment);
    if (!checked.ok) {
      return { ok: false, error: `Invalid agent path "${target}": ${checked.error}` };
    }
    validatedSegments.push(checked.value);
  }

  const fullPath = `${ROOT_AGENT_PATH}/${validatedSegments.join('/')}`;
  if (fullPath.length > SUBAGENT_LIMITS.agentPathMaxLength) {
    return {
      ok: false,
      error: `Resolved agent path exceeds maximum length (${SUBAGENT_LIMITS.agentPathMaxLength}).`,
    };
  }
  return { ok: true, value: fullPath };
}

/** Validates and normalizes an optional `path_prefix` for `list_agents`. */
export function resolveListPathPrefix(
  callerPath: string,
  rawPrefix: string | undefined,
): PathValidationResult {
  if (rawPrefix === undefined || !rawPrefix.trim()) {
    return { ok: true, value: ROOT_AGENT_PATH };
  }
  return resolveAgentTargetPath(callerPath, rawPrefix);
}

/** True when `agentPath` equals `prefix` or is a descendant of `prefix`. */
export function matchesPathPrefix(agentPath: string, prefix: string): boolean {
  const normPath = normalizeCanonicalPath(agentPath);
  const normPrefix = normalizeCanonicalPath(prefix);
  return normPath === normPrefix || normPath.startsWith(`${normPrefix}/`);
}
