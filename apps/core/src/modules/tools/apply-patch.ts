import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { APPLY_PATCH_TOOL_NAME, extractPatchPaths } from '../../runtime/apply-patch-paths.js';
import { defineTool, Type, type ModuleTool } from '../../runtime/module.js';
import {
  captureFileSnapshot,
  checkStaleRead,
  type FileConcurrencyTracker,
  resolveCanonicalToolPath,
} from './file-concurrency.js';

const BEGIN_PATCH_MARKER = '*** Begin Patch';
const END_PATCH_MARKER = '*** End Patch';
const ADD_FILE_PREFIX = '*** Add File:';
const DELETE_FILE_PREFIX = '*** Delete File:';
const UPDATE_FILE_PREFIX = '*** Update File:';
const MOVE_TO_PREFIX = '*** Move to:';
const EOF_MARKER = '*** End of File';
const CHUNK_HEADER_PREFIX = '@@';

export type UpdateChunk = {
  readonly changeContext?: string | undefined;
  readonly oldLines: readonly string[];
  readonly newLines: readonly string[];
  readonly isEndOfFile: boolean;
};

export type PatchHunk =
  | { readonly kind: 'add'; readonly path: string; readonly contents: string }
  | { readonly kind: 'delete'; readonly path: string }
  | {
      readonly kind: 'update';
      readonly path: string;
      readonly moveTo?: string | undefined;
      readonly chunks: readonly UpdateChunk[];
    };

export class PatchParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PatchParseError';
  }
}

export class PatchApplyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PatchApplyError';
  }
}

function isFileHeaderLine(line: string): boolean {
  return (
    line.startsWith(ADD_FILE_PREFIX) ||
    line.startsWith(DELETE_FILE_PREFIX) ||
    line.startsWith(UPDATE_FILE_PREFIX) ||
    line === END_PATCH_MARKER
  );
}

function normalizeUnicodePunctuation(line: string): string {
  return line
    .trim()
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, '-')
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, ' ');
}

/**
 * Progressive sequence matcher mirroring Codex `apply_patch` `seek_sequence`:
 * exact -> trimEnd -> trim -> Unicode punctuation normalization.
 */
function seekSequence(
  lines: readonly string[],
  pattern: readonly string[],
  startIndex: number,
  eof: boolean,
): number {
  if (pattern.length === 0) return startIndex;
  if (pattern.length > lines.length) return -1;

  const searchStart = eof ? Math.max(startIndex, lines.length - pattern.length) : startIndex;
  const maxStart = lines.length - pattern.length;
  if (searchStart > maxStart) return -1;

  const matchers: ReadonlyArray<(a: string, b: string) => boolean> = [
    (a, b) => a === b,
    (a, b) => a.trimEnd() === b.trimEnd(),
    (a, b) => a.trim() === b.trim(),
    (a, b) => normalizeUnicodePunctuation(a) === normalizeUnicodePunctuation(b),
  ];

  for (const eq of matchers) {
    for (let i = searchStart; i <= maxStart; i++) {
      let ok = true;
      for (let j = 0; j < pattern.length; j++) {
        if (!eq(lines[i + j]!, pattern[j]!)) {
          ok = false;
          break;
        }
      }
      if (ok) return i;
    }
  }
  return -1;
}

/**
 * Parses a Codex-compatible `apply_patch` document into ordered file hunks.
 */
export function parsePatch(patchText: string): PatchHunk[] {
  if (typeof patchText !== 'string' || !patchText.trim()) {
    throw new PatchParseError('Patch text must be a non-empty string.');
  }
  const rawLines = patchText.replace(/\r\n?/g, '\n').trim().split('\n');
  if (rawLines[0]?.trim() !== BEGIN_PATCH_MARKER) {
    throw new PatchParseError(`The first line of the patch must be '${BEGIN_PATCH_MARKER}'.`);
  }
  if (rawLines.at(-1)?.trim() !== END_PATCH_MARKER) {
    throw new PatchParseError(`The last line of the patch must be '${END_PATCH_MARKER}'.`);
  }

  const hunks: PatchHunk[] = [];
  let idx = 1;
  const endIdx = rawLines.length - 1;

  while (idx < endIdx) {
    const line = rawLines[idx]!;
    if (!line.trim()) {
      idx++;
      continue;
    }

    if (line.startsWith(ADD_FILE_PREFIX)) {
      const path = line.slice(ADD_FILE_PREFIX.length).trim();
      if (!path) throw new PatchParseError(`Line ${idx + 1}: missing file path after '${ADD_FILE_PREFIX}'.`);
      idx++;
      const addedLines: string[] = [];
      while (idx < endIdx && !isFileHeaderLine(rawLines[idx]!)) {
        const contentLine = rawLines[idx]!;
        if (!contentLine.startsWith('+')) {
          throw new PatchParseError(
            `Line ${idx + 1}: expected '+'-prefixed line inside '*** Add File: ${path}', got: ${contentLine}`,
          );
        }
        addedLines.push(contentLine.slice(1));
        idx++;
      }
      const contents = addedLines.length > 0 ? `${addedLines.join('\n')}\n` : '';
      hunks.push({ kind: 'add', path, contents });
      continue;
    }

    if (line.startsWith(DELETE_FILE_PREFIX)) {
      const path = line.slice(DELETE_FILE_PREFIX.length).trim();
      if (!path) throw new PatchParseError(`Line ${idx + 1}: missing file path after '${DELETE_FILE_PREFIX}'.`);
      idx++;
      hunks.push({ kind: 'delete', path });
      continue;
    }

    if (line.startsWith(UPDATE_FILE_PREFIX)) {
      const path = line.slice(UPDATE_FILE_PREFIX.length).trim();
      if (!path) throw new PatchParseError(`Line ${idx + 1}: missing file path after '${UPDATE_FILE_PREFIX}'.`);
      idx++;

      let moveTo: string | undefined;
      if (idx < endIdx && rawLines[idx]!.startsWith(MOVE_TO_PREFIX)) {
        moveTo = rawLines[idx]!.slice(MOVE_TO_PREFIX.length).trim();
        if (!moveTo) throw new PatchParseError(`Line ${idx + 1}: missing destination path after '${MOVE_TO_PREFIX}'.`);
        idx++;
      }

      const chunks: UpdateChunk[] = [];
      while (idx < endIdx && !isFileHeaderLine(rawLines[idx]!)) {
        let changeContext: string | undefined;
        const header = rawLines[idx]!;
        if (header === CHUNK_HEADER_PREFIX) {
          idx++;
        } else if (header.startsWith(`${CHUNK_HEADER_PREFIX} `)) {
          changeContext = header.slice(CHUNK_HEADER_PREFIX.length + 1);
          idx++;
        } else if (chunks.length > 0) {
          throw new PatchParseError(
            `Line ${idx + 1}: expected '@@' chunk header in '*** Update File: ${path}', got: ${header}`,
          );
        }

        const oldLines: string[] = [];
        const newLines: string[] = [];
        let isEndOfFile = false;
        let parsedAny = false;

        while (idx < endIdx) {
          const chunkLine = rawLines[idx]!;
          if (isFileHeaderLine(chunkLine)) break;
          if (chunkLine === CHUNK_HEADER_PREFIX || chunkLine.startsWith(`${CHUNK_HEADER_PREFIX} `)) break;
          if (chunkLine === EOF_MARKER) {
            isEndOfFile = true;
            idx++;
            break;
          }
          if (chunkLine === '') {
            // Treat bare empty lines inside a chunk as empty context lines (matches Codex).
            oldLines.push('');
            newLines.push('');
            parsedAny = true;
            idx++;
            continue;
          }
          const prefix = chunkLine[0];
          const body = chunkLine.slice(1);
          if (prefix === ' ') {
            oldLines.push(body);
            newLines.push(body);
            parsedAny = true;
            idx++;
          } else if (prefix === '-') {
            oldLines.push(body);
            parsedAny = true;
            idx++;
          } else if (prefix === '+') {
            newLines.push(body);
            parsedAny = true;
            idx++;
          } else {
            throw new PatchParseError(
              `Line ${idx + 1}: unexpected line prefix in '*** Update File: ${path}': ${chunkLine}`,
            );
          }
        }

        if (!parsedAny) {
          throw new PatchParseError(`Empty update chunk in '*** Update File: ${path}'.`);
        }
        chunks.push({ changeContext, oldLines, newLines, isEndOfFile });
      }

      if (chunks.length === 0 && !moveTo) {
        throw new PatchParseError(`Update hunk for '${path}' contains no chunks and no '*** Move to:' target.`);
      }
      hunks.push({ kind: 'update', path, moveTo, chunks });
      continue;
    }

    throw new PatchParseError(`Line ${idx + 1}: unexpected patch header: ${line}`);
  }

  if (hunks.length === 0) {
    throw new PatchParseError('Patch contains no file operations.');
  }
  return hunks;
}

function stripBom(content: string): { bom: string; text: string } {
  return content.startsWith('\uFEFF') ? { bom: '\uFEFF', text: content.slice(1) } : { bom: '', text: content };
}

function detectLineEnding(text: string): '\r\n' | '\n' {
  const crlf = text.indexOf('\r\n');
  const lf = text.indexOf('\n');
  if (lf === -1 || crlf === -1) return '\n';
  return crlf < lf ? '\r\n' : '\n';
}

/**
 * Applies parsed `UpdateChunk[]` to `originalContent` in memory, preserving BOM and line endings.
 */
export function applyUpdateChunks(
  originalContent: string,
  chunks: readonly UpdateChunk[],
  displayPath: string,
): { newContent: string; baseNormalized: string; nextNormalized: string } {
  const { bom, text } = stripBom(originalContent);
  const ending = detectLineEnding(text);
  const baseNormalized = text.replace(/\r\n/g, '\n');

  if (chunks.length === 0) {
    return { newContent: originalContent, baseNormalized, nextNormalized: baseNormalized };
  }

  const originalLines = baseNormalized.split('\n');
  const hadTrailingNewline = originalLines.at(-1) === '';
  if (hadTrailingNewline) {
    originalLines.pop();
  }

  const replacements: Array<{ start: number; oldLen: number; newLines: readonly string[] }> = [];
  let lineCursor = 0;

  for (const chunk of chunks) {
    if (chunk.changeContext !== undefined) {
      const ctxIdx = seekSequence(originalLines, [chunk.changeContext], lineCursor, false);
      if (ctxIdx === -1) {
        throw new PatchApplyError(
          `Failed to find context '${chunk.changeContext}' in '${displayPath}'.`,
        );
      }
      lineCursor = ctxIdx + 1;
    }

    if (chunk.oldLines.length === 0) {
      const insertionIdx = originalLines.length;
      replacements.push({ start: insertionIdx, oldLen: 0, newLines: chunk.newLines });
      continue;
    }

    let pattern = chunk.oldLines;
    let newSlice = chunk.newLines;
    let found = seekSequence(originalLines, pattern, lineCursor, chunk.isEndOfFile);

    // Retry once without a trailing empty line (matching Codex EOF trailing newline tolerance).
    if (found === -1 && pattern.at(-1) === '') {
      pattern = pattern.slice(0, -1);
      if (newSlice.at(-1) === '') {
        newSlice = newSlice.slice(0, -1);
      }
      found = seekSequence(originalLines, pattern, lineCursor, chunk.isEndOfFile);
    }

    if (found === -1) {
      const preview = chunk.oldLines.slice(0, 3).join('\n');
      throw new PatchApplyError(
        `Failed to find expected lines in '${displayPath}':\n${preview}`,
      );
    }

    replacements.push({ start: found, oldLen: pattern.length, newLines: newSlice });
    lineCursor = found + pattern.length;
  }

  replacements.sort((a, b) => a.start - b.start);
  const nextLines = [...originalLines];
  for (let i = replacements.length - 1; i >= 0; i--) {
    const rep = replacements[i]!;
    nextLines.splice(rep.start, rep.oldLen, ...rep.newLines);
  }

  let nextNormalized = nextLines.join('\n');
  if (nextLines.length > 0 && (hadTrailingNewline || originalContent.length === 0)) {
    nextNormalized += '\n';
  }
  const restored = ending === '\r\n' ? nextNormalized.replace(/\n/g, '\r\n') : nextNormalized;
  return { newContent: bom + restored, baseNormalized, nextNormalized };
}

function formatSimpleDiff(displayPath: string, before: string | null, after: string | null): string {
  const toLines = (val: string | null): string[] => {
    if (val === null || val === '') return [];
    const norm = val.replace(/\r\n/g, '\n');
    const lines = norm.split('\n');
    if (lines.at(-1) === '') lines.pop();
    return lines;
  };
  const oldLines = toLines(before);
  const newLines = toLines(after);
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }
  const out: string[] = [`--- a/${displayPath}`, `+++ b/${displayPath}`];
  const ctxStart = Math.max(0, prefix - 2);
  const oldEnd = oldLines.length - suffix;
  const newEnd = newLines.length - suffix;
  const ctxEnd = Math.min(oldLines.length, oldEnd + 2);
  for (let i = ctxStart; i < prefix; i++) out.push(` ${i + 1} ${oldLines[i]!}`);
  for (let i = prefix; i < oldEnd; i++) out.push(`-${i + 1} ${oldLines[i]!}`);
  for (let i = prefix; i < newEnd; i++) out.push(`+${i + 1} ${newLines[i]!}`);
  for (let i = oldEnd; i < ctxEnd; i++) out.push(` ${i + 1} ${oldLines[i]!}`);
  return out.join('\n');
}

type PreparedAction =
  | {
      readonly kind: 'add';
      readonly displayPath: string;
      readonly canonicalPath: string;
      readonly content: string;
      readonly existedBefore: boolean;
      readonly priorBytes: Buffer | null;
      readonly diff: string;
    }
  | {
      readonly kind: 'delete';
      readonly displayPath: string;
      readonly canonicalPath: string;
      readonly priorBytes: Buffer;
      readonly diff: string;
    }
  | {
      readonly kind: 'update';
      readonly displayPath: string;
      readonly canonicalPath: string;
      readonly moveToDisplay?: string | undefined;
      readonly moveToCanonical?: string | undefined;
      readonly content: string;
      readonly priorBytes: Buffer;
      readonly destExistedBefore: boolean;
      readonly destPriorBytes: Buffer | null;
      readonly diff: string;
    };

const APPLY_PATCH_DESCRIPTION = [
  'Apply a patch to create, update, delete, or move one or more files atomically.',
  'All target files are pre-validated (including stale-read checks) before any disk writes occur.',
  'Format:',
  '*** Begin Patch',
  '*** Add File: path/to/new.ts',
  '+line 1',
  '*** Update File: path/to/existing.ts',
  '*** Move to: path/to/renamed.ts  (optional)',
  '@@ optional context line',
  ' unchanged context line',
  '-removed line',
  '+added line',
  '*** Delete File: path/to/obsolete.ts',
  '*** End Patch',
].join('\n');

export function createApplyPatchTool(tracker: FileConcurrencyTracker): ModuleTool {
  return {
    ...defineTool({
      name: APPLY_PATCH_TOOL_NAME,
      description: APPLY_PATCH_DESCRIPTION,
      parameters: Type.Object({
        patch: Type.String({
          minLength: 1,
          description: 'Codex-format patch text wrapped in *** Begin Patch and *** End Patch.',
        }),
      }),
      subject: ({ patch }) => {
        const paths = extractPatchPaths(patch);
        if (paths.length === 0) return {};
        return {
          path: paths.length === 1 ? paths[0]! : `${paths[0]!} (+${paths.length - 1} more)`,
        };
      },
      async execute(args, api, context) {
        let hunks: PatchHunk[];
        try {
          hunks = parsePatch(args.patch);
        } catch (error) {
          return {
            isError: true,
            output: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
            details: { code: 'invalid_patch' },
          };
        }

        const convId = String(api.conversationId);
        const resolvedHunks = await Promise.all(
          hunks.map(async hunk => {
            const canonicalPath = await resolveCanonicalToolPath(hunk.path, api, context);
            const moveToCanonical =
              hunk.kind === 'update' && hunk.moveTo
                ? await resolveCanonicalToolPath(hunk.moveTo, api, context)
                : undefined;
            return { hunk, canonicalPath, moveToCanonical };
          }),
        );

        const allCanonicalPaths: string[] = [];
        const touchedSet = new Set<string>();
        for (const item of resolvedHunks) {
          if (touchedSet.has(item.canonicalPath)) {
            return {
              isError: true,
              output: [
                {
                  type: 'text',
                  text: `Duplicate patch operation targeting "${item.hunk.path}". Combine edits to the same file into one hunk.`,
                },
              ],
              details: { code: 'invalid_patch' },
            };
          }
          touchedSet.add(item.canonicalPath);
          allCanonicalPaths.push(item.canonicalPath);
          if (item.moveToCanonical && item.moveToCanonical !== item.canonicalPath) {
            if (touchedSet.has(item.moveToCanonical)) {
              return {
                isError: true,
                output: [
                  {
                    type: 'text',
                    text: `Duplicate patch operation targeting move destination "${item.hunk.kind === 'update' ? item.hunk.moveTo : ''}".`,
                  },
                ],
                details: { code: 'invalid_patch' },
              };
            }
            touchedSet.add(item.moveToCanonical);
            allCanonicalPaths.push(item.moveToCanonical);
          }
        }

        return tracker.withPathLocks(allCanonicalPaths, async () => {
          if (context.abortSignal?.aborted) {
            throw new Error('Operation aborted');
          }

          // Phase 1: Pre-validate stale-read state and compute all target contents BEFORE writing anything.
          const prepared: PreparedAction[] = [];
          for (const { hunk, canonicalPath, moveToCanonical } of resolvedHunks) {
            const stale = await checkStaleRead(tracker, convId, canonicalPath, hunk.path, APPLY_PATCH_TOOL_NAME);
            if (stale) return stale;

            if (moveToCanonical && moveToCanonical !== canonicalPath && hunk.kind === 'update' && hunk.moveTo) {
              const destStale = await checkStaleRead(
                tracker,
                convId,
                moveToCanonical,
                hunk.moveTo,
                APPLY_PATCH_TOOL_NAME,
              );
              if (destStale) return destStale;
            }

            if (hunk.kind === 'add') {
              const existingStat = await stat(canonicalPath).catch((err: NodeJS.ErrnoException) => {
                if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
                throw err;
              });
              if (existingStat?.isDirectory()) {
                return {
                  isError: true,
                  output: [{ type: 'text', text: `Cannot add file "${hunk.path}": path is a directory.` }],
                  details: { code: 'apply_patch_failed', path: hunk.path },
                };
              }
              const priorBytes = existingStat?.isFile() ? await readFile(canonicalPath) : null;
              prepared.push({
                kind: 'add',
                displayPath: hunk.path,
                canonicalPath,
                content: hunk.contents,
                existedBefore: priorBytes !== null,
                priorBytes,
                diff: formatSimpleDiff(hunk.path, priorBytes?.toString('utf8') ?? null, hunk.contents),
              });
              continue;
            }

            if (hunk.kind === 'delete') {
              const existingStat = await stat(canonicalPath).catch((err: NodeJS.ErrnoException) => {
                if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
                throw err;
              });
              if (!existingStat) {
                return {
                  isError: true,
                  output: [{ type: 'text', text: `Cannot delete file "${hunk.path}": file does not exist.` }],
                  details: { code: 'apply_patch_failed', path: hunk.path },
                };
              }
              if (!existingStat.isFile()) {
                return {
                  isError: true,
                  output: [{ type: 'text', text: `Cannot delete file "${hunk.path}": path is not a regular file.` }],
                  details: { code: 'apply_patch_failed', path: hunk.path },
                };
              }
              const priorBytes = await readFile(canonicalPath);
              prepared.push({
                kind: 'delete',
                displayPath: hunk.path,
                canonicalPath,
                priorBytes,
                diff: formatSimpleDiff(hunk.path, priorBytes.toString('utf8'), null),
              });
              continue;
            }

            // hunk.kind === 'update'
            const srcStat = await stat(canonicalPath).catch((err: NodeJS.ErrnoException) => {
              if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
              throw err;
            });
            if (!srcStat) {
              return {
                isError: true,
                output: [{ type: 'text', text: `Cannot update file "${hunk.path}": file does not exist.` }],
                details: { code: 'apply_patch_failed', path: hunk.path },
              };
            }
            if (!srcStat.isFile()) {
              return {
                isError: true,
                output: [{ type: 'text', text: `Cannot update file "${hunk.path}": path is not a regular file.` }],
                details: { code: 'apply_patch_failed', path: hunk.path },
              };
            }
            const priorBytes = await readFile(canonicalPath);
            let updated: { newContent: string; baseNormalized: string; nextNormalized: string };
            try {
              updated = applyUpdateChunks(priorBytes.toString('utf8'), hunk.chunks, hunk.path);
            } catch (error) {
              return {
                isError: true,
                output: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
                details: { code: 'apply_patch_failed', path: hunk.path },
              };
            }

            let destPriorBytes: Buffer | null = null;
            if (moveToCanonical && moveToCanonical !== canonicalPath) {
              const destStat = await stat(moveToCanonical).catch((err: NodeJS.ErrnoException) => {
                if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
                throw err;
              });
              if (destStat?.isDirectory()) {
                return {
                  isError: true,
                  output: [
                    {
                      type: 'text',
                      text: `Cannot move "${hunk.path}" to "${hunk.moveTo}": destination is a directory.`,
                    },
                  ],
                  details: { code: 'apply_patch_failed', path: hunk.moveTo ?? hunk.path },
                };
              }
              if (destStat?.isFile()) {
                destPriorBytes = await readFile(moveToCanonical);
              }
            }

            prepared.push({
              kind: 'update',
              displayPath: hunk.path,
              canonicalPath,
              moveToDisplay: hunk.moveTo,
              moveToCanonical: moveToCanonical && moveToCanonical !== canonicalPath ? moveToCanonical : undefined,
              content: updated.newContent,
              priorBytes,
              destExistedBefore: destPriorBytes !== null,
              destPriorBytes,
              diff: formatSimpleDiff(
                hunk.moveTo ?? hunk.path,
                updated.baseNormalized,
                updated.nextNormalized,
              ),
            });
          }

          if (context.abortSignal?.aborted) {
            throw new Error('Operation aborted');
          }

          // Phase 2: Commit all validated operations to disk with best-effort rollback on unexpected I/O failure.
          const committed: PreparedAction[] = [];
          try {
            for (const action of prepared) {
              if (action.kind === 'add') {
                await mkdir(dirname(action.canonicalPath), { recursive: true });
                await writeFile(action.canonicalPath, action.content, 'utf8');
                committed.push(action);
              } else if (action.kind === 'delete') {
                await unlink(action.canonicalPath);
                committed.push(action);
              } else if (action.moveToCanonical) {
                await mkdir(dirname(action.moveToCanonical), { recursive: true });
                await writeFile(action.moveToCanonical, action.content, 'utf8');
                await unlink(action.canonicalPath);
                committed.push(action);
              } else {
                await writeFile(action.canonicalPath, action.content, 'utf8');
                committed.push(action);
              }
            }
          } catch (writeError) {
            // Best-effort rollback of already-committed operations in reverse order.
            for (let i = committed.length - 1; i >= 0; i--) {
              const prev = committed[i]!;
              try {
                if (prev.kind === 'add') {
                  if (prev.existedBefore && prev.priorBytes !== null) {
                    await writeFile(prev.canonicalPath, prev.priorBytes);
                  } else {
                    await unlink(prev.canonicalPath).catch(() => {});
                  }
                } else if (prev.kind === 'delete') {
                  await mkdir(dirname(prev.canonicalPath), { recursive: true });
                  await writeFile(prev.canonicalPath, prev.priorBytes);
                } else if (prev.moveToCanonical) {
                  await mkdir(dirname(prev.canonicalPath), { recursive: true });
                  await writeFile(prev.canonicalPath, prev.priorBytes);
                  if (prev.destExistedBefore && prev.destPriorBytes !== null) {
                    await writeFile(prev.moveToCanonical, prev.destPriorBytes);
                  } else {
                    await unlink(prev.moveToCanonical).catch(() => {});
                  }
                } else {
                  await writeFile(prev.canonicalPath, prev.priorBytes);
                }
              } catch {
                // Best-effort rollback; preserve original error.
              }
            }
            throw writeError;
          }

          // Phase 3: Refresh this conversation's FileConcurrencyTracker snapshots for all touched files.
          const summaryLines: string[] = ['Success. Updated the following files:'];
          const addedFiles: string[] = [];
          const modifiedFiles: string[] = [];
          const deletedFiles: string[] = [];
          const fileDetails: Array<{ path: string; action: 'add' | 'update' | 'delete' | 'move'; from?: string }> = [];

          for (const action of prepared) {
            if (action.kind === 'add') {
              const postCanonical = await resolveCanonicalToolPath(action.displayPath, api, context).catch(
                () => action.canonicalPath,
              );
              const snap = await captureFileSnapshot(postCanonical).catch(() => null);
              if (snap) {
                tracker.record(convId, postCanonical, snap);
                if (postCanonical !== action.canonicalPath) tracker.record(convId, action.canonicalPath, snap);
              }
              summaryLines.push(`A ${action.displayPath}`);
              addedFiles.push(action.displayPath);
              fileDetails.push({ path: action.displayPath, action: 'add' });
            } else if (action.kind === 'delete') {
              tracker.delete(convId, action.canonicalPath);
              summaryLines.push(`D ${action.displayPath}`);
              deletedFiles.push(action.displayPath);
              fileDetails.push({ path: action.displayPath, action: 'delete' });
            } else if (action.moveToCanonical && action.moveToDisplay) {
              tracker.delete(convId, action.canonicalPath);
              const postCanonical = await resolveCanonicalToolPath(action.moveToDisplay, api, context).catch(
                () => action.moveToCanonical!,
              );
              const snap = await captureFileSnapshot(postCanonical).catch(() => null);
              if (snap) {
                tracker.record(convId, postCanonical, snap);
                if (postCanonical !== action.moveToCanonical) tracker.record(convId, action.moveToCanonical, snap);
              }
              summaryLines.push(`R ${action.displayPath} -> ${action.moveToDisplay}`);
              modifiedFiles.push(action.moveToDisplay);
              fileDetails.push({ path: action.moveToDisplay, action: 'move', from: action.displayPath });
            } else {
              const snap = await captureFileSnapshot(action.canonicalPath).catch(() => null);
              if (snap) tracker.record(convId, action.canonicalPath, snap);
              summaryLines.push(`M ${action.displayPath}`);
              modifiedFiles.push(action.displayPath);
              fileDetails.push({ path: action.displayPath, action: 'update' });
            }
          }

          const outputText = summaryLines.join('\n');
          const combinedDiff = prepared.map(item => item.diff).join('\n');

          return {
            output: [{ type: 'text', text: outputText }],
            details: {
              files: fileDetails,
              diff: combinedDiff,
              summary: {
                added: addedFiles,
                modified: modifiedFiles,
                deleted: deletedFiles,
              },
            },
          };
        });
      },
    }),
    effect: 'files',
  };
}
