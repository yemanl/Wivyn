import { randomBytes } from 'node:crypto';
import { constants as fsConstants, lstatSync, unlinkSync } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, unlink } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import type { Message, ToolResultMessage } from '@earendil-works/pi-ai';
import type { EntryRecord } from '@earendil-works/pi-durable';

export const DEFAULT_HEAD_RATIO = 0.6;
export const TOOL_OUTPUT_DIR_NAME = 'tool-output';
/** Matches Pi Durable's default tool output limits (50 KiB UTF-8, 2,000 lines). */
export const PI_MAX_TOOL_OUTPUT_BYTES = 50 * 1024;
export const PI_MAX_TOOL_OUTPUT_LINES = 2_000;
const SPILL_COLLISION_RETRIES = 8;

export type HeadTailTruncationResult = {
  readonly text: string;
  readonly truncated: boolean;
  readonly originalChars: number;
  readonly originalLines: number;
  readonly omittedChars: number;
  readonly omittedLines: number;
};

export type TruncateHeadTailOptions = {
  readonly headRatio?: number | undefined;
  /** Maximum UTF-8 byte length of the rendered output (plus `reservedSuffix` if supplied). */
  readonly maxBytes?: number | undefined;
  /** Maximum line count of the rendered output (plus `reservedSuffix` if supplied). */
  readonly maxLines?: number | undefined;
  /** Extra suffix appended after the truncated output (e.g. spill notice) that must fit inside the budgets. */
  readonly reservedSuffix?: string | undefined;
  /**
   * When true, measure char/byte/line budgets as the inner JSON-string payload
   * (i.e. `JSON.stringify(value).slice(1, -1)`), accounting for JSON escaping such as `\n` -> `\\n` and `"` -> `\"`.
   */
  readonly jsonStringEncoded?: boolean | undefined;
};

export type SpillAndTruncateInput = {
  readonly text: string;
  readonly maxChars: number;
  /** Optional UTF-8 byte limit covering the returned text including omission marker and spill notice. */
  readonly maxBytes?: number | undefined;
  /** Optional line limit covering the returned text including omission marker and spill notice. */
  readonly maxLines?: number | undefined;
  /** When true, budgets are measured as JSON-string-encoded payload (e.g. for JSON-wrapped tool results). */
  readonly jsonStringEncoded?: boolean | undefined;
  /**
   * Optional dynamic overhead calculator (in UTF-8 bytes) for outer JSON wrapper fields that depend on the
   * final `spillPath` (e.g. `{ url, content: "", spillPath, originalChars }`). Subtracted from `maxBytes`.
   */
  readonly outerEnvelopeBytes?: ((spillPath: string | undefined, originalChars: number) => number) | undefined;
  readonly dataDirectory?: string | undefined;
  readonly conversationId?: string | number | undefined;
  readonly keyPrefix: string;
  readonly nowMs?: number | undefined;
  readonly headRatio?: number | undefined;
  /** Optional deterministic key generator for collision-retry tests. */
  readonly generateUniqueKey?: ((attempt: number) => string) | undefined;
  /** Optional hook invoked after directory validation and before file creation (for race tests). */
  readonly onBeforeFileCreate?: ((validatedConvDir: string) => void | Promise<void>) | undefined;
};

export type SpillAndTruncateResult = HeadTailTruncationResult & {
  readonly spillPath?: string | undefined;
};

export function countLines(text: string): number {
  if (!text) return 0;
  let lines = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) lines++;
  }
  return lines;
}

function countNewlines(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) count++;
  }
  return count;
}

/** Sanitizes a path segment for `<dataDirectory>/tool-output/<conversationId>/<key>.txt`. */
export function sanitizePathSegment(raw: string | number | undefined, fallback: string): string {
  const str = raw === undefined ? '' : String(raw).trim();
  const cleaned = str
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^\.+/, '')
    .replace(/\.+$/, '')
    .slice(0, 96);
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback;
  return cleaned;
}

/** Resolves `<dataDirectory>` from a module's `<dataDirectory>/modules/<name>` directory. */
export function dataDirectoryFromModuleDir(moduleDirectory: string | undefined): string | undefined {
  if (!moduleDirectory) return undefined;
  return resolve(moduleDirectory, '../..');
}

export function spillRootFor(dataDirectory: string): string {
  return join(dataDirectory, TOOL_OUTPUT_DIR_NAME);
}

/** Clamps a slice end index so it never splits a UTF-16 surrogate pair. */
export function clampSurrogateEnd(text: string, end: number): number {
  const clamped = Math.max(0, Math.min(text.length, end));
  if (clamped <= 0 || clamped >= text.length) return clamped;
  const prev = text.charCodeAt(clamped - 1);
  if (prev >= 0xd800 && prev <= 0xdbff) return clamped - 1;
  return clamped;
}

/** Clamps a slice start index so it never splits a UTF-16 surrogate pair. */
export function clampSurrogateStart(text: string, start: number): number {
  const clamped = Math.max(0, Math.min(text.length, start));
  if (clamped <= 0 || clamped >= text.length) return clamped;
  const curr = text.charCodeAt(clamped);
  if (curr >= 0xdc00 && curr <= 0xdfff) return clamped + 1;
  return clamped;
}

/** Unicode-safe prefix slice that never splits a UTF-16 surrogate pair. */
export function sliceUnicodePrefix(text: string, maxUnits: number): string {
  if (maxUnits <= 0) return '';
  if (text.length <= maxUnits) return text;
  return text.slice(0, clampSurrogateEnd(text, maxUnits));
}

/** Unicode-safe suffix slice that never splits a UTF-16 surrogate pair. */
export function sliceUnicodeSuffix(text: string, maxUnits: number): string {
  if (maxUnits <= 0) return '';
  if (text.length <= maxUnits) return text;
  return text.slice(clampSurrogateStart(text, text.length - maxUnits));
}

/** Bounds a metadata string (e.g. URL, title, connector/tool name) to at most `maxChars` UTF-16 units safely. */
export function boundMetadataString(value: string, maxChars: number): string {
  const safeMax = Math.max(0, Math.floor(maxChars));
  if (value.length <= safeMax) return value;
  if (safeMax <= 3) return sliceUnicodePrefix(value, safeMax);
  return `${sliceUnicodePrefix(value, safeMax - 3)}...`;
}

/**
 * Serializes a JSON tool payload and guarantees the final output strictly satisfies Pi's
 * byte and line limits. If the primary payload exceeds limits (e.g. unexpected metadata expansion),
 * serializes a guaranteed-small fallback preserving recovery metadata.
 */
export function enforceJsonOutputEnvelope(
  payload: unknown,
  fallback: () => unknown,
  maxBytes = PI_MAX_TOOL_OUTPUT_BYTES,
  maxLines = PI_MAX_TOOL_OUTPUT_LINES,
): string {
  const serialized = JSON.stringify(payload);
  if (Buffer.byteLength(serialized, 'utf8') <= maxBytes && countLines(serialized) <= maxLines) {
    return serialized;
  }
  const fbSerialized = JSON.stringify(fallback());
  if (Buffer.byteLength(fbSerialized, 'utf8') <= maxBytes && countLines(fbSerialized) <= maxLines) {
    return fbSerialized;
  }
  return JSON.stringify({ truncated: true, error: 'Tool output exceeded envelope limit.' });
}

type Measurement = {
  readonly chars: number;
  readonly bytes: number;
  readonly lines: number;
  readonly newlines: number;
};

function measureOutput(text: string, jsonStringEncoded: boolean): Measurement {
  if (jsonStringEncoded) {
    const encoded = JSON.stringify(text);
    // Strip the enclosing quotes so measurements reflect the exact contribution inside a JSON string field.
    const innerChars = encoded.length - 2;
    const innerBytes = Buffer.byteLength(encoded, 'utf8') - 2;
    return { chars: innerChars, bytes: innerBytes, lines: 1, newlines: 0 };
  }
  const newlines = countNewlines(text);
  return {
    chars: text.length,
    bytes: Buffer.byteLength(text, 'utf8'),
    lines: text.length === 0 ? 0 : newlines + 1,
    newlines,
  };
}

function fitsLimits(
  text: string,
  maxChars: number,
  maxBytes: number | undefined,
  maxLines: number | undefined,
  jsonStringEncoded: boolean,
): boolean {
  // Fast-path: serialized/UTF-8 length is always >= UTF-16 char length (1 UTF-16 unit >= 1 UTF-8 byte in JSON).
  if (text.length > maxChars) return false;
  if (maxBytes !== undefined && text.length > maxBytes) return false;
  const m = measureOutput(text, jsonStringEncoded);
  if (m.chars > maxChars) return false;
  if (maxBytes !== undefined && m.bytes > maxBytes) return false;
  if (maxLines !== undefined && m.lines > maxLines) return false;
  return true;
}

function countNewlinesInRange(text: string, start: number, end: number): number {
  let count = 0;
  for (let i = start; i < end; i++) {
    if (text.charCodeAt(i) === 10) count++;
  }
  return count;
}

function verboseMarker(omittedChars: number, omittedLines: number, originalChars: number, originalLines: number): string {
  return (
    `\n\n[... ${omittedChars} chars / ${omittedLines} lines omitted ` +
    `(original: ${originalChars} chars, ${originalLines} lines) ...]\n\n`
  );
}

function compactMarker(omittedChars: number): string {
  return `[...${omittedChars} omitted...]`;
}

function binarySearchHead(
  text: string,
  maxEnd: number,
  fits: (headEnd: number) => boolean,
): number {
  let low = 0;
  let high = clampSurrogateEnd(text, maxEnd);
  while (low < high) {
    const rawMid = Math.ceil((low + high) / 2);
    const mid = clampSurrogateEnd(text, rawMid);
    if (mid <= low) {
      // Surrogate pair straddles rawMid; test rawMid + 1 if within high, else stop.
      const next = rawMid + 1 <= high ? clampSurrogateEnd(text, rawMid + 1) : low;
      if (next > low && fits(next)) {
        low = next;
      }
      break;
    }
    if (fits(mid)) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return low;
}

function binarySearchTail(
  text: string,
  minStart: number,
  fits: (tailStart: number) => boolean,
): number {
  const n = text.length;
  const maxLen = Math.max(0, n - minStart);
  let low = 0;
  let high = maxLen;
  while (low < high) {
    const rawMid = Math.ceil((low + high) / 2);
    const start = clampSurrogateStart(text, n - rawMid);
    const actualLen = n - start;
    if (actualLen <= low) {
      const nextLen = rawMid + 1 <= high ? rawMid + 1 : low;
      const nextStart = clampSurrogateStart(text, n - nextLen);
      if (n - nextStart > low && fits(nextStart)) {
        low = n - nextStart;
      }
      break;
    }
    if (fits(start)) {
      low = actualLen;
    } else {
      high = rawMid - 1;
    }
  }
  return clampSurrogateStart(text, n - low);
}

/**
 * Head+tail (middle) truncation preserving leading headers/schemas (default 60%)
 * and trailing errors/summaries (default 40%), separated by an omission marker
 * reporting omitted chars/lines and original totals.
 *
 * Strictly enforces character, UTF-8 byte, and line budgets INCLUDING the omission marker,
 * any `reservedSuffix` (e.g. spill notice), and optional JSON-string serialization overhead.
 */
export function truncateHeadTail(
  text: string,
  maxChars: number,
  options?: TruncateHeadTailOptions,
): HeadTailTruncationResult {
  const originalChars = text.length;
  const originalLines = countLines(text);
  const safeMaxChars = Math.max(0, Math.floor(maxChars));
  const safeMaxBytes = options?.maxBytes !== undefined ? Math.max(0, Math.floor(options.maxBytes)) : undefined;
  const safeMaxLines = options?.maxLines !== undefined ? Math.max(0, Math.floor(options.maxLines)) : undefined;
  const jsonEncoded = Boolean(options?.jsonStringEncoded);
  const reservedSuffix = options?.reservedSuffix ?? '';

  if (fitsLimits(text, safeMaxChars, safeMaxBytes, safeMaxLines, jsonEncoded)) {
    return {
      text,
      truncated: false,
      originalChars,
      originalLines,
      omittedChars: 0,
      omittedLines: 0,
    };
  }

  if (safeMaxChars === 0 || safeMaxBytes === 0 || safeMaxLines === 0) {
    return {
      text: '',
      truncated: true,
      originalChars,
      originalLines,
      omittedChars: originalChars,
      omittedLines: originalLines,
    };
  }

  const ratio = Math.min(0.9, Math.max(0.1, options?.headRatio ?? DEFAULT_HEAD_RATIO));
  const suffixToReserve = fitsLimits(reservedSuffix, safeMaxChars, safeMaxBytes, safeMaxLines, jsonEncoded)
    ? reservedSuffix
    : '';
  const suffixM = measureOutput(suffixToReserve, jsonEncoded);

  const markerTiers: Array<{
    readonly worst: string;
    readonly build: (omittedChars: number, omittedLines: number) => string;
  }> = [
    {
      worst: verboseMarker(originalChars, originalLines, originalChars, originalLines),
      build: (oc, ol) => verboseMarker(oc, ol, originalChars, originalLines),
    },
    {
      worst: compactMarker(originalChars),
      build: oc => compactMarker(oc),
    },
    {
      worst: '...',
      build: () => '...',
    },
    {
      worst: '',
      build: () => '',
    },
  ];

  // Pick the richest marker tier that fits together with the reserved suffix.
  let chosenTier = markerTiers.at(-1)!;
  for (const tier of markerTiers) {
    if (fitsLimits(`${tier.worst}${suffixToReserve}`, safeMaxChars, safeMaxBytes, safeMaxLines, jsonEncoded)) {
      chosenTier = tier;
      break;
    }
  }

  const worstM = measureOutput(chosenTier.worst, jsonEncoded);
  const availChars = Math.max(0, safeMaxChars - worstM.chars - suffixM.chars);
  const availBytes =
    safeMaxBytes !== undefined ? Math.max(0, safeMaxBytes - worstM.bytes - suffixM.bytes) : undefined;
  const availNewlines =
    !jsonEncoded && safeMaxLines !== undefined
      ? Math.max(0, safeMaxLines - 1 - worstM.newlines - suffixM.newlines)
      : undefined;

  const headCharBudget = Math.floor(availChars * ratio);
  const tailCharBudget = Math.max(0, availChars - headCharBudget);
  const headByteBudget = availBytes !== undefined ? Math.floor(availBytes * ratio) : undefined;
  const tailByteBudget = availBytes !== undefined ? Math.max(0, availBytes - headByteBudget!) : undefined;
  const headNewlineBudget = availNewlines !== undefined ? Math.floor(availNewlines * ratio) : undefined;
  const tailNewlineBudget = availNewlines !== undefined ? Math.max(0, availNewlines - headNewlineBudget!) : undefined;

  const headMaxUnits = Math.min(
    originalChars,
    headCharBudget,
    headByteBudget !== undefined ? headByteBudget : originalChars,
  );
  let headEnd = binarySearchHead(text, headMaxUnits, end => {
    const candidate = text.slice(0, end);
    const m = measureOutput(candidate, jsonEncoded);
    if (m.chars > headCharBudget) return false;
    if (headByteBudget !== undefined && m.bytes > headByteBudget) return false;
    if (headNewlineBudget !== undefined && m.newlines > headNewlineBudget) return false;
    return true;
  });

  const tailMaxUnits = Math.min(
    originalChars - headEnd,
    tailCharBudget,
    tailByteBudget !== undefined ? tailByteBudget : originalChars - headEnd,
  );
  const tailMinStart = Math.max(headEnd, originalChars - tailMaxUnits);
  let tailStart = binarySearchTail(text, tailMinStart, start => {
    const candidate = text.slice(start);
    const m = measureOutput(candidate, jsonEncoded);
    if (m.chars > tailCharBudget) return false;
    if (tailByteBudget !== undefined && m.bytes > tailByteBudget) return false;
    if (tailNewlineBudget !== undefined && m.newlines > tailNewlineBudget) return false;
    return true;
  });

  // Ensure at least one character is omitted when truncation was triggered.
  if (tailStart <= headEnd && originalChars > 0) {
    if (tailStart < originalChars) {
      tailStart = clampSurrogateStart(text, Math.min(originalChars, headEnd + 1));
    } else if (headEnd > 0) {
      headEnd = clampSurrogateEnd(text, Math.max(0, headEnd - 1));
    }
  }

  const renderAt = (he: number, ts: number) => {
    const oc = Math.max(0, ts - he);
    const ol = oc === 0 ? 0 : countNewlinesInRange(text, he, ts) + 1;
    const marker = chosenTier.build(oc, ol);
    return {
      rendered: `${text.slice(0, he)}${marker}${text.slice(ts)}`,
      omittedChars: oc,
      omittedLines: ol,
    };
  };

  let out = renderAt(headEnd, tailStart);

  // Final strict guarantee: shrink tail then head if surrogate clamping or edge lines pushed over any budget.
  while (
    !fitsLimits(`${out.rendered}${suffixToReserve}`, safeMaxChars, safeMaxBytes, safeMaxLines, jsonEncoded) &&
    (tailStart < originalChars || headEnd > 0)
  ) {
    if (tailStart < originalChars) {
      tailStart = clampSurrogateStart(text, Math.min(originalChars, tailStart + Math.max(1, Math.floor((originalChars - tailStart) / 4))));
    } else if (headEnd > 0) {
      headEnd = clampSurrogateEnd(text, Math.max(0, headEnd - Math.max(1, Math.floor(headEnd / 4))));
    }
    out = renderAt(headEnd, tailStart);
  }

  if (!fitsLimits(`${out.rendered}${suffixToReserve}`, safeMaxChars, safeMaxBytes, safeMaxLines, jsonEncoded)) {
    // Absolute fallback when even the chosen tier couldn't fit with suffix: emit empty/minimal slice within bounds.
    const prefixEnd = binarySearchHead(text, safeMaxChars, end =>
      fitsLimits(text.slice(0, end), safeMaxChars, safeMaxBytes, safeMaxLines, jsonEncoded),
    );
    const fallbackText = text.slice(0, prefixEnd);
    const omitted = text.slice(prefixEnd);
    return {
      text: fallbackText,
      truncated: true,
      originalChars,
      originalLines,
      omittedChars: omitted.length,
      omittedLines: omitted.length === 0 ? 0 : countLines(omitted),
    };
  }

  return {
    text: out.rendered,
    truncated: true,
    originalChars,
    originalLines,
    omittedChars: out.omittedChars,
    omittedLines: out.omittedLines,
  };
}

type PinnedDir = {
  readonly path: string;
  readonly handle: FileHandle;
  readonly dev: number;
  readonly ino: number;
};

// Darwin's <sys/fcntl.h> O_NOFOLLOW_ANY rejects symlinks in every
// component. Node does not expose openat/unlinkat, and Darwin /dev/fd
// cannot resolve children like Linux /proc/self/fd. A real directory
// substitution can still race creation, so validate again before writing.
const NO_FOLLOW = process.platform === 'darwin' ? 0x20000000 : (fsConstants.O_NOFOLLOW ?? 0);

const DIR_OPEN_FLAGS =
  fsConstants.O_RDONLY |
  (fsConstants.O_DIRECTORY ?? 0) |
  NO_FOLLOW;

const EXCLUSIVE_FILE_FLAGS =
  fsConstants.O_WRONLY |
  fsConstants.O_CREAT |
  fsConstants.O_EXCL |
  NO_FOLLOW;

async function openPinnedSubdir(parentCanonical: string, segment: string): Promise<PinnedDir> {
  const target = join(parentCanonical, segment);
  const tryOpenDir = async (): Promise<FileHandle> => {
    return open(target, DIR_OPEN_FLAGS);
  };

  let handle: FileHandle;
  try {
    handle = await tryOpenDir();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') {
      try {
        await mkdir(target, { mode: 0o700 });
      } catch (mkdirErr) {
        if ((mkdirErr as NodeJS.ErrnoException)?.code !== 'EEXIST') throw mkdirErr;
      }
      handle = await tryOpenDir();
    } else if (code === 'ELOOP' || code === 'EMLINK') {
      throw new Error(`Refusing to follow symlink in spill directory: ${segment}`);
    } else if (code === 'ENOTDIR') {
      throw new Error(`Spill path is not a directory: ${segment}`);
    } else {
      throw err;
    }
  }

  try {
    const st = await handle.stat();
    if (!st.isDirectory()) {
      throw new Error(`Spill path is not a directory: ${segment}`);
    }
    const lst = await lstat(target);
    if (lst.isSymbolicLink() || !lst.isDirectory() || lst.dev !== st.dev || lst.ino !== st.ino) {
      throw new Error(`Spill directory changed or became a symlink during validation: ${segment}`);
    }
    const resolved = await realpath(target);
    const rel = relative(parentCanonical, resolved);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
      throw new Error(`Spill directory escapes canonical data directory: ${segment}`);
    }
    return { path: resolved, handle, dev: st.dev, ino: st.ino };
  } catch (err) {
    await handle.close().catch(() => {});
    throw err;
  }
}

async function verifyPinnedDirIntact(dir: PinnedDir, label: string): Promise<void> {
  const lst = await lstat(dir.path);
  if (lst.isSymbolicLink() || !lst.isDirectory() || lst.dev !== dir.dev || lst.ino !== dir.ino) {
    throw new Error(`Spill directory was replaced during file creation: ${label}`);
  }
}

async function ensureCanonicalDataDir(dataDirectory: string): Promise<string> {
  try {
    const st = await lstat(dataDirectory);
    if (!st.isDirectory() && !st.isSymbolicLink()) {
      throw new Error('Data directory path is not a directory');
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
    } else {
      throw err;
    }
  }
  return realpath(dataDirectory);
}

/**
 * Resolves the canonical spill directories allowed for a conversation under `dataDirectory`.
 * Rejects symlink escapes and returns only directories strictly inside the canonical `tool-output` root.
 */
export async function resolveAllowedSpillDirs(
  dataDirectory: string | undefined,
  conversationIds: readonly (string | number | undefined)[],
): Promise<string[]> {
  if (!dataDirectory) return [];
  let canonicalData: string;
  try {
    canonicalData = await realpath(dataDirectory);
  } catch {
    canonicalData = resolve(dataDirectory);
  }
  const spillRoot = join(canonicalData, TOOL_OUTPUT_DIR_NAME);
  let canonicalRoot = spillRoot;
  try {
    const st = await lstat(spillRoot);
    if (st.isSymbolicLink() || !st.isDirectory()) return [];
    canonicalRoot = await realpath(spillRoot);
    const rootRel = relative(canonicalData, canonicalRoot);
    if (!rootRel || rootRel.startsWith('..') || isAbsolute(rootRel)) return [];
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') return [];
  }

  const dirs: string[] = [];
  const seen = new Set<string>();
  for (const rawId of conversationIds) {
    if (rawId === undefined || rawId === '') continue;
    const segment = sanitizePathSegment(rawId, '');
    if (!segment || seen.has(segment)) continue;
    seen.add(segment);
    const candidate = join(canonicalRoot, segment);
    try {
      const st = await lstat(candidate);
      if (st.isSymbolicLink() || !st.isDirectory()) continue;
      const resolvedDir = await realpath(candidate);
      const rel = relative(canonicalRoot, resolvedDir);
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue;
      dirs.push(resolvedDir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        dirs.push(candidate);
      }
    }
  }
  return dirs;
}

/**
 * Writes oversized tool output verbatim to `<dataDirectory>/tool-output/<conversationId>/<key>.txt`
 * (when `dataDirectory` is provided) using symlink-safe canonical directories and exclusive (`wx`)
 * file creation, then returns a head+tail truncated excerpt strictly bounded by char, UTF-8 byte,
 * and line limits INCLUDING the omission marker, spill notice, and any JSON envelope overhead.
 * Callers MUST apply secret redaction BEFORE invoking this helper so spill files never hold secrets.
 */
export async function spillAndTruncate(input: SpillAndTruncateInput): Promise<SpillAndTruncateResult> {
  const jsonEncoded = Boolean(input.jsonStringEncoded);
  const baseEnvelopeBytes = input.outerEnvelopeBytes ? input.outerEnvelopeBytes(undefined, input.text.length) : 0;
  const checkMaxBytes =
    input.maxBytes !== undefined ? Math.max(0, input.maxBytes - baseEnvelopeBytes) : undefined;

  if (fitsLimits(input.text, Math.max(0, Math.floor(input.maxChars)), checkMaxBytes, input.maxLines, jsonEncoded)) {
    return {
      text: input.text,
      truncated: false,
      originalChars: input.text.length,
      originalLines: countLines(input.text),
      omittedChars: 0,
      omittedLines: 0,
    };
  }

  let spillPath: string | undefined;
  if (input.dataDirectory) {
    const canonicalDataDir = await ensureCanonicalDataDir(input.dataDirectory);
    const pinnedRoot = await openPinnedSubdir(canonicalDataDir, TOOL_OUTPUT_DIR_NAME);
    let pinnedConv: PinnedDir | undefined;
    try {
      const convSegment = sanitizePathSegment(input.conversationId, 'shared');
      pinnedConv = await openPinnedSubdir(pinnedRoot.path, convSegment);
      const prefix = sanitizePathSegment(input.keyPrefix, 'output');
      const stamp = input.nowMs !== undefined ? String(Math.max(0, Math.floor(input.nowMs))) : 'spill';

      const useLinuxFdAnchor = process.platform === 'linux';
      for (let attempt = 0; attempt < SPILL_COLLISION_RETRIES; attempt++) {
        const unique = input.generateUniqueKey
          ? sanitizePathSegment(input.generateUniqueKey(attempt), randomBytes(4).toString('hex'))
          : randomBytes(4).toString('hex');
        const fileName = `${prefix}-${stamp}-${unique}.txt`;
        const candidate = join(pinnedConv.path, fileName);
        const openTarget = useLinuxFdAnchor ? `/proc/self/fd/${pinnedConv.handle.fd}/${fileName}` : candidate;

        // Verify pinned directory handles still match the live path before opening.
        await verifyPinnedDirIntact(pinnedRoot, TOOL_OUTPUT_DIR_NAME);
        await verifyPinnedDirIntact(pinnedConv, convSegment);

        if (input.onBeforeFileCreate) await input.onBeforeFileCreate(pinnedConv.path);
        let fileHandle: FileHandle;
        try {
          fileHandle = await open(openTarget, EXCLUSIVE_FILE_FLAGS, 0o600);
        } catch (err) {
          if ((err as NodeJS.ErrnoException)?.code === 'EEXIST') continue;
          throw err;
        }

        let openedStat: { dev: number; ino: number } | undefined;
        try {
          // Re-verify pinned directories AND file inode before writing any bytes.
          const fstat = await fileHandle.stat();
          openedStat = { dev: fstat.dev, ino: fstat.ino };
          await verifyPinnedDirIntact(pinnedRoot, TOOL_OUTPUT_DIR_NAME);
          await verifyPinnedDirIntact(pinnedConv, convSegment);
          const cstat = await lstat(candidate);
          if (cstat.isSymbolicLink() || cstat.dev !== fstat.dev || cstat.ino !== fstat.ino) {
            throw new Error(`Spill file path no longer matches opened handle: ${fileName}`);
          }
          await fileHandle.writeFile(input.text, 'utf8');
        } catch (writeErr) {
          await fileHandle.close().catch(() => {});
          if (useLinuxFdAnchor) {
            await unlink(openTarget).catch(() => {});
          } else if (openedStat) {
            // Minimize the check-to-unlink window on platforms without unlinkat.
            try {
              await verifyPinnedDirIntact(pinnedRoot, TOOL_OUTPUT_DIR_NAME);
              await verifyPinnedDirIntact(pinnedConv, convSegment);
              const cstat = lstatSync(candidate);
              if (!cstat.isSymbolicLink() && cstat.dev === openedStat.dev && cstat.ino === openedStat.ino) {
                unlinkSync(candidate);
              }
            } catch {
              // Preserve the original failure if cleanup is unsafe or fails.
            }
          }
          throw writeErr;
        }
        await fileHandle.close();
        spillPath = candidate;
        break;
      }
      if (!spillPath) {
        throw new Error('Failed to create unique spill file after collision retries');
      }
    } finally {
      if (pinnedConv) await pinnedConv.handle.close().catch(() => {});
      await pinnedRoot.handle.close().catch(() => {});
    }
  }

  const notice = spillPath
    ? `\n[full output saved to ${spillPath}; use read with offset/limit]`
    : '';
  const finalEnvelopeBytes = input.outerEnvelopeBytes ? input.outerEnvelopeBytes(spillPath, input.text.length) : 0;
  const effectiveMaxBytes =
    input.maxBytes !== undefined ? Math.max(0, input.maxBytes - finalEnvelopeBytes) : undefined;

  const truncated = truncateHeadTail(input.text, input.maxChars, {
    headRatio: input.headRatio,
    maxBytes: effectiveMaxBytes,
    maxLines: input.maxLines,
    reservedSuffix: notice,
    jsonStringEncoded: jsonEncoded,
  });

  const combined = `${truncated.text}${notice}`;
  const finalText =
    notice &&
    fitsLimits(combined, Math.max(0, Math.floor(input.maxChars)), effectiveMaxBytes, input.maxLines, jsonEncoded)
      ? combined
      : truncated.text;

  return {
    ...truncated,
    text: finalText,
    ...(spillPath ? { spillPath } : {}),
  };
}

/**
 * Writes a managed artifact (such as a redacted spill file or script-generated image) into
 * `<dataDirectory>/tool-output/<conversationId>/<subDir?>/<fileName>` with symlink-safe directory
 * validation and `0o600` file permissions.
 */
export async function writeManagedSpillArtifact(input: {
  readonly dataDirectory: string;
  readonly conversationId?: string | number | undefined;
  readonly subDir?: string | undefined;
  readonly fileName: string;
  readonly data: string | Uint8Array;
}): Promise<string> {
  const canonicalDataDir = await ensureCanonicalDataDir(input.dataDirectory);
  const pinnedRoot = await openPinnedSubdir(canonicalDataDir, TOOL_OUTPUT_DIR_NAME);
  let pinnedConv: PinnedDir | undefined;
  let pinnedSub: PinnedDir | undefined;
  try {
    const convSegment = sanitizePathSegment(input.conversationId, 'shared');
    pinnedConv = await openPinnedSubdir(pinnedRoot.path, convSegment);
    let targetDir = pinnedConv;
    let targetLabel = convSegment;
    if (input.subDir) {
      const subSegment = sanitizePathSegment(input.subDir, 'artifact');
      pinnedSub = await openPinnedSubdir(pinnedConv.path, subSegment);
      targetDir = pinnedSub;
      targetLabel = subSegment;
    }

    const safeFileName = sanitizePathSegment(input.fileName, 'artifact.bin');
    const candidate = join(targetDir.path, safeFileName);
    const useLinuxFdAnchor = process.platform === 'linux';
    const openTarget = useLinuxFdAnchor ? `/proc/self/fd/${targetDir.handle.fd}/${safeFileName}` : candidate;

    await verifyPinnedDirIntact(pinnedRoot, TOOL_OUTPUT_DIR_NAME);
    await verifyPinnedDirIntact(pinnedConv, convSegment);
    if (pinnedSub) await verifyPinnedDirIntact(pinnedSub, targetLabel);

    // Replace any pre-existing regular file on replay (never follow symlinks).
    try {
      const existing = await lstat(candidate);
      if (existing.isSymbolicLink() || !existing.isFile()) {
        throw new Error(`Refusing to overwrite non-regular artifact path: ${safeFileName}`);
      }
      await unlink(useLinuxFdAnchor ? openTarget : candidate);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
    }

    const fileHandle = await open(openTarget, EXCLUSIVE_FILE_FLAGS, 0o600);
    let openedStat: { dev: number; ino: number } | undefined;
    try {
      const fstat = await fileHandle.stat();
      openedStat = { dev: fstat.dev, ino: fstat.ino };
      await verifyPinnedDirIntact(pinnedRoot, TOOL_OUTPUT_DIR_NAME);
      await verifyPinnedDirIntact(pinnedConv, convSegment);
      if (pinnedSub) await verifyPinnedDirIntact(pinnedSub, targetLabel);
      const cstat = await lstat(candidate);
      if (cstat.isSymbolicLink() || cstat.dev !== fstat.dev || cstat.ino !== fstat.ino) {
        throw new Error(`Artifact path no longer matches opened handle: ${safeFileName}`);
      }
      if (typeof input.data === 'string') {
        await fileHandle.writeFile(input.data, 'utf8');
      } else {
        await fileHandle.writeFile(input.data);
      }
    } catch (writeErr) {
      await fileHandle.close().catch(() => {});
      if (useLinuxFdAnchor) {
        await unlink(openTarget).catch(() => {});
      } else if (openedStat) {
        try {
          const cstat = lstatSync(candidate);
          if (!cstat.isSymbolicLink() && cstat.dev === openedStat.dev && cstat.ino === openedStat.ino) {
            unlinkSync(candidate);
          }
        } catch {
          // Preserve original error.
        }
      }
      throw writeErr;
    }
    await fileHandle.close();
    return candidate;
  } finally {
    if (pinnedSub) await pinnedSub.handle.close().catch(() => {});
    if (pinnedConv) await pinnedConv.handle.close().catch(() => {});
    await pinnedRoot.handle.close().catch(() => {});
  }
}

/**
 * Ensures and returns the canonical managed subdirectory `<dataDirectory>/tool-output/<conversationId>/<subDir>`
 * with symlink-safe validation and `0o700` permissions.
 */
export async function ensureManagedSpillSubdir(input: {
  readonly dataDirectory: string;
  readonly conversationId?: string | number | undefined;
  readonly subDir: string;
}): Promise<string> {
  const canonicalDataDir = await ensureCanonicalDataDir(input.dataDirectory);
  const pinnedRoot = await openPinnedSubdir(canonicalDataDir, TOOL_OUTPUT_DIR_NAME);
  let pinnedConv: PinnedDir | undefined;
  let pinnedSub: PinnedDir | undefined;
  try {
    const convSegment = sanitizePathSegment(input.conversationId, 'shared');
    pinnedConv = await openPinnedSubdir(pinnedRoot.path, convSegment);
    const subSegment = sanitizePathSegment(input.subDir, 'artifact');
    pinnedSub = await openPinnedSubdir(pinnedConv.path, subSegment);
    return pinnedSub.path;
  } finally {
    if (pinnedSub) await pinnedSub.handle.close().catch(() => {});
    if (pinnedConv) await pinnedConv.handle.close().catch(() => {});
    await pinnedRoot.handle.close().catch(() => {});
  }
}

/** Counts `.txt` spill files stored for one conversation under `<dataDirectory>/tool-output/<id>/`. */
export async function countSpillFiles(
  dataDirectory: string | undefined,
  conversationIds: readonly (string | number | undefined)[],
): Promise<number> {
  if (!dataDirectory) return 0;
  const allowedDirs = await resolveAllowedSpillDirs(dataDirectory, conversationIds);
  let total = 0;
  for (const dir of allowedDirs) {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isFile() && !entry.isSymbolicLink() && entry.name.endsWith('.txt')) total++;
    }
  }
  return total;
}

/**
 * Validates that `candidatePath` is a clean, normalized absolute file path strictly inside one of
 * `allowedDirs` (or, when `allowedDirs` is omitted in pure unit tests, a clean absolute path without
 * traversal or control characters).
 */
export function isTrustedSpillPath(
  candidatePath: unknown,
  allowedDirs?: readonly string[],
): candidatePath is string {
  if (typeof candidatePath !== 'string') return false;
  const trimmed = candidatePath.trim();
  if (!trimmed || trimmed !== candidatePath) return false;
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return false;
  if (!isAbsolute(trimmed)) return false;
  const normalized = resolve(trimmed);
  if (normalized !== trimmed) return false;
  if (!allowedDirs) return true;
  if (allowedDirs.length === 0) return false;
  return allowedDirs.some(dir => {
    const normDir = resolve(dir);
    const rel = relative(normDir, normalized);
    return Boolean(rel) && !rel.startsWith('..') && !isAbsolute(rel);
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Extracts trusted Pi Durable `bash` spill paths from `pi.tool-result` entry diagnostics
 * (`data.diagnostics` entries with `code === 'full_output'` and `message` starting with `Full output: `).
 * Records one slot (`string | undefined`) per `bash` `toolResult` occurrence for each `toolCallId`
 * in chronological order so reused call IDs stay aligned even when earlier occurrences did not spill.
 */
export function extractTrustedBashSpillPaths(
  entries: readonly EntryRecord[],
  contributions?: readonly (readonly Message[])[],
): Map<string, Array<string | undefined>> {
  const byCallId = new Map<string, Array<string | undefined>>();
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (entry.kind !== 'pi.tool-result') continue;
    const msgs = contributions ? (contributions[i] ?? []) : (entry.model ?? []);
    const bashMsg = msgs.find(
      (m): m is ToolResultMessage => m.role === 'toolResult' && m.toolName === 'bash',
    );
    if (!bashMsg) continue;
    let foundPath: string | undefined;
    if (isRecord(entry.data) && Array.isArray(entry.data.diagnostics)) {
      for (const diag of entry.data.diagnostics) {
        if (!isRecord(diag)) continue;
        if (diag.code !== 'full_output' || typeof diag.message !== 'string') continue;
        const prefix = 'Full output: ';
        if (diag.message.startsWith(prefix)) {
          const candidate = diag.message.slice(prefix.length).trim();
          if (candidate && !/[\x00-\x1f\x7f]/.test(candidate)) {
            foundPath = candidate;
            break;
          }
        }
      }
    }
    const queue = byCallId.get(bashMsg.toolCallId) ?? [];
    queue.push(foundPath);
    byCallId.set(bashMsg.toolCallId, queue);
  }
  return byCallId;
}

/**
 * Extracts a trusted spill path from structured tool-result metadata (`details.spillPath` for Wivyn tools
 * validated against `allowedSpillDirs`, or Pi structured `full_output` diagnostic for `bash`).
 * Never parses arbitrary untrusted substrings from raw tool output text.
 */
export function extractTrustedToolSpillPath(
  message: ToolResultMessage,
  options?: {
    readonly allowedSpillDirs?: readonly string[] | undefined;
    readonly trustedBashSpillPath?: string | undefined;
  },
): string | undefined {
  if (message.toolName === 'bash') {
    const candidate = options?.trustedBashSpillPath;
    if (candidate && !/[\x00-\x1f\x7f]/.test(candidate)) return candidate;
    return undefined;
  }
  if (
    message.toolName === 'connector_call' ||
    message.toolName === 'web_fetch' ||
    message.toolName === 'codemode'
  ) {
    const details = (message as { details?: unknown }).details;
    if (!isRecord(details)) return undefined;
    if (isTrustedSpillPath(details.spillPath, options?.allowedSpillDirs)) {
      return details.spillPath;
    }
  }
  return undefined;
}
