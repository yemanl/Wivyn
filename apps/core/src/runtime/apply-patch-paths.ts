export const APPLY_PATCH_TOOL_NAME = 'apply_patch';

const PATCH_HEADER_PREFIXES = [
  '*** Add File:',
  '*** Update File:',
  '*** Delete File:',
  '*** Move to:',
] as const;

function pushUnique(out: string[], seen: Set<string>, raw: string): void {
  const trimmed = raw.trim();
  if (!trimmed || seen.has(trimmed)) return;
  seen.add(trimmed);
  out.push(trimmed);
}

/**
 * Extracts all unique file paths referenced by a Codex-format `apply_patch` document
 * (`Add File`, `Update File`, `Delete File`, and `Move to` destinations) in patch order.
 */
export function extractPatchPaths(patchText: string): string[] {
  if (!patchText) return [];
  const paths: string[] = [];
  const seen = new Set<string>();
  const lines = patchText.replace(/\r\n?/g, '\n').split('\n');
  for (const line of lines) {
    for (const prefix of PATCH_HEADER_PREFIXES) {
      if (line.startsWith(prefix)) {
        pushUnique(paths, seen, line.slice(prefix.length));
        break;
      }
    }
  }
  return paths;
}

/**
 * Extracts paths that exist on disk after an `apply_patch` succeeds (`Add File`, `Update File`
 * when not moved, and `Move to` destinations), excluding deleted/moved-from source paths.
 */
export function extractPatchWrittenPaths(patchText: string): string[] {
  if (!patchText) return [];
  const written: string[] = [];
  const seen = new Set<string>();
  const lines = patchText.replace(/\r\n?/g, '\n').split('\n');
  let pendingUpdate: string | null = null;
  const flushPending = () => {
    if (pendingUpdate) {
      pushUnique(written, seen, pendingUpdate);
      pendingUpdate = null;
    }
  };
  for (const line of lines) {
    if (line.startsWith('*** Add File:')) {
      flushPending();
      pushUnique(written, seen, line.slice('*** Add File:'.length));
    } else if (line.startsWith('*** Update File:')) {
      flushPending();
      pendingUpdate = line.slice('*** Update File:'.length).trim() || null;
    } else if (line.startsWith('*** Move to:')) {
      pendingUpdate = null;
      pushUnique(written, seen, line.slice('*** Move to:'.length));
    } else if (line.startsWith('*** Delete File:') || line.startsWith('*** End Patch')) {
      flushPending();
    }
  }
  flushPending();
  return written;
}

/**
 * Extracts target file paths from tool arguments for `apply_patch` (all patch paths)
 * or standard single-path file tools (`path` / `file_path` / `filePath`).
 */
export function extractFileToolPaths(toolName: string, args: unknown): string[] {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return [];
  const record = args as Record<string, unknown>;
  if (toolName.trim().toLowerCase() === APPLY_PATCH_TOOL_NAME) {
    const rawPatch =
      typeof record.patch === 'string'
        ? record.patch
        : typeof record.input === 'string'
          ? record.input
          : '';
    return extractPatchPaths(rawPatch);
  }
  for (const key of ['path', 'file_path', 'filePath']) {
    const value = record[key];
    if (typeof value === 'string' && value.trim().length > 0) {
      return [value.trim()];
    }
  }
  return [];
}
