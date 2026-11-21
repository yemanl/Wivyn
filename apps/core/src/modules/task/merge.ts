/**
 * Pure line-level 3-way merge for concurrent LayerFS subagent edits.
 *
 * Aligns `current` (already applied by an earlier subagent) and `incoming` (from a concurrent subagent)
 * against their shared `base` snapshot:
 * - Non-overlapping hunks merge cleanly without conflict.
 * - Identical overlapping hunks deduplicate cleanly.
 * - Divergent overlapping hunks emit standard conflict markers and return `ok: false`.
 */

export type ThreeWayMergeResult =
  | { ok: true; merged: string }
  | { ok: false; conflictPreview: string };

type EditHunk = {
  baseStart: number;
  baseEnd: number;
  lines: string[];
};

const MAX_LCS_CELLS = 4_000_000;

/** Returns false if the buffer appears to be binary (contains NUL byte). */
export function isTextBuffer(buf: Buffer): boolean {
  const limit = Math.min(buf.length, 8192);
  for (let i = 0; i < limit; i++) {
    if (buf[i] === 0) return false;
  }
  return true;
}

function splitLines(text: string): string[] {
  if (!text) return [];
  // Keep line endings attached to each line so trailing newline semantics are preserved exactly.
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

/**
 * Computes edit hunks transforming `base` lines into `target` lines using LCS.
 * Returns null if the file is too large for exact LCS (caller falls back to conflict).
 */
function diffHunks(base: readonly string[], target: readonly string[]): EditHunk[] | null {
  // Trim common prefix and suffix first to keep DP tiny for typical edits.
  let prefix = 0;
  const minLen = Math.min(base.length, target.length);
  while (prefix < minLen && base[prefix] === target[prefix]) prefix++;

  let suffix = 0;
  while (
    suffix < minLen - prefix
    && base[base.length - 1 - suffix] === target[target.length - 1 - suffix]
  ) {
    suffix++;
  }

  const bSlice = base.slice(prefix, base.length - suffix);
  const tSlice = target.slice(prefix, target.length - suffix);
  const m = bSlice.length;
  const n = tSlice.length;

  if (m === 0 && n === 0) return [];
  if (m === 0 || n === 0) {
    return [{ baseStart: prefix, baseEnd: prefix + m, lines: tSlice }];
  }
  if (m * n > MAX_LCS_CELLS) return null;

  // Standard LCS DP table (Uint32Array for speed & low memory).
  const stride = n + 1;
  const dp = new Uint32Array((m + 1) * stride);
  for (let i = m - 1; i >= 0; i--) {
    const row = i * stride;
    const nextRow = (i + 1) * stride;
    const bLine = bSlice[i];
    for (let j = n - 1; j >= 0; j--) {
      if (bLine === tSlice[j]) {
        dp[row + j] = dp[nextRow + j + 1]! + 1;
      } else {
        const down = dp[nextRow + j]!;
        const right = dp[row + j + 1]!;
        dp[row + j] = down >= right ? down : right;
      }
    }
  }

  // Walk LCS to collect matched anchors, then convert gaps into EditHunks.
  const hunks: EditHunk[] = [];
  let i = 0;
  let j = 0;
  let gapBStart = 0;
  let gapTStart = 0;
  let inGap = false;

  const flushGap = (bEnd: number, tEnd: number) => {
    if (!inGap) return;
    hunks.push({
      baseStart: prefix + gapBStart,
      baseEnd: prefix + bEnd,
      lines: tSlice.slice(gapTStart, tEnd),
    });
    inGap = false;
  };

  while (i < m && j < n) {
    if (bSlice[i] === tSlice[j]) {
      flushGap(i, j);
      i++;
      j++;
    } else if (dp[(i + 1) * stride + j]! >= dp[i * stride + (j + 1)]!) {
      if (!inGap) { gapBStart = i; gapTStart = j; inGap = true; }
      i++;
    } else {
      if (!inGap) { gapBStart = i; gapTStart = j; inGap = true; }
      j++;
    }
  }
  if (i < m || j < n) {
    if (!inGap) { gapBStart = i; gapTStart = j; inGap = true; }
    flushGap(m, n);
  }

  return hunks;
}

function sameLines(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function ensureNewline(lines: readonly string[]): string {
  const joined = lines.join('');
  return joined.endsWith('\n') || joined === '' ? joined : `${joined}\n`;
}

/**
 * Merges `current` and `incoming` against `base`.
 * Non-overlapping changes merge cleanly; overlapping divergent regions produce conflict hunks.
 */
export function threeWayMerge(
  baseText: string,
  currentText: string,
  incomingText: string,
  currentLabel: string,
  incomingLabel: string,
): ThreeWayMergeResult {
  if (currentText === incomingText) return { ok: true, merged: currentText };
  if (currentText === baseText) return { ok: true, merged: incomingText };
  if (incomingText === baseText) return { ok: true, merged: currentText };

  const base = splitLines(baseText);
  const current = splitLines(currentText);
  const incoming = splitLines(incomingText);

  const aHunks = diffHunks(base, current);
  const bHunks = diffHunks(base, incoming);
  if (!aHunks || !bHunks) {
    const preview = [
      `<<<<<<< ${currentLabel}`,
      currentText.slice(0, 1200),
      '=======',
      incomingText.slice(0, 1200),
      `>>>>>>> ${incomingLabel}`,
    ].join('\n');
    return { ok: false, conflictPreview: preview };
  }

  const merged: string[] = [];
  const conflictBlocks: string[] = [];
  let cursor = 0;
  let ai = 0;
  let bi = 0;

  while (ai < aHunks.length || bi < bHunks.length) {
    const a = aHunks[ai];
    const b = bHunks[bi];

    // Emit single non-overlapping hunk from A.
    if (a && (!b || a.baseEnd < b.baseStart || (a.baseEnd === b.baseStart && a.baseStart < a.baseEnd && b.baseStart < b.baseEnd))) {
      for (let k = cursor; k < a.baseStart; k++) merged.push(base[k]!);
      merged.push(...a.lines);
      cursor = a.baseEnd;
      ai++;
      continue;
    }

    // Emit single non-overlapping hunk from B.
    if (b && (!a || b.baseEnd < a.baseStart || (b.baseEnd === a.baseStart && a.baseStart < a.baseEnd && b.baseStart < b.baseEnd))) {
      for (let k = cursor; k < b.baseStart; k++) merged.push(base[k]!);
      merged.push(...b.lines);
      cursor = b.baseEnd;
      bi++;
      continue;
    }

    // Overlapping region: group all transitively overlapping hunks from A and B.
    let regionStart = Math.min(a!.baseStart, b!.baseStart);
    let regionEnd = Math.max(a!.baseEnd, b!.baseEnd);
    const aGroup: EditHunk[] = [];
    const bGroup: EditHunk[] = [];

    let advanced = true;
    while (advanced) {
      advanced = false;
      while (ai < aHunks.length) {
        const next = aHunks[ai]!;
        if (next.baseStart <= regionEnd) {
          aGroup.push(next);
          regionStart = Math.min(regionStart, next.baseStart);
          regionEnd = Math.max(regionEnd, next.baseEnd);
          ai++;
          advanced = true;
        } else {
          break;
        }
      }
      while (bi < bHunks.length) {
        const next = bHunks[bi]!;
        if (next.baseStart <= regionEnd) {
          bGroup.push(next);
          regionStart = Math.min(regionStart, next.baseStart);
          regionEnd = Math.max(regionEnd, next.baseEnd);
          bi++;
          advanced = true;
        } else {
          break;
        }
      }
    }

    // Reconstruct A's and B's versions of [regionStart, regionEnd).
    const applyGroup = (group: EditHunk[]): string[] => {
      const out: string[] = [];
      let pos = regionStart;
      for (const h of group) {
        for (let k = pos; k < h.baseStart; k++) out.push(base[k]!);
        out.push(...h.lines);
        pos = h.baseEnd;
      }
      for (let k = pos; k < regionEnd; k++) out.push(base[k]!);
      return out;
    };

    const aRegion = applyGroup(aGroup);
    const bRegion = applyGroup(bGroup);

    for (let k = cursor; k < regionStart; k++) merged.push(base[k]!);
    if (sameLines(aRegion, bRegion)) {
      merged.push(...aRegion);
    } else {
      const ctxBefore = base.slice(Math.max(0, regionStart - 2), regionStart).join('');
      const ctxAfter = base.slice(regionEnd, Math.min(base.length, regionEnd + 2)).join('');
      conflictBlocks.push(
        `@@ line ${regionStart + 1} @@\n`
        + ctxBefore
        + `<<<<<<< ${currentLabel}\n`
        + ensureNewline(aRegion)
        + '=======\n'
        + ensureNewline(bRegion)
        + `>>>>>>> ${incomingLabel}\n`
        + ctxAfter,
      );
    }
    cursor = regionEnd;
  }

  if (conflictBlocks.length > 0) {
    const joined = conflictBlocks.join('\n').trim();
    return {
      ok: false,
      conflictPreview: joined.length > 4000 ? `${joined.slice(0, 4000)}\n...(truncated)` : joined,
    };
  }

  for (let k = cursor; k < base.length; k++) merged.push(base[k]!);
  return { ok: true, merged: merged.join('') };
}
