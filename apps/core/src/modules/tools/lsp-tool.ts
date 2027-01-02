import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineTool, Type, type ModuleTool } from '../../runtime/module.js';
import { APPLY_PATCH_TOOL_NAME, extractFileToolPaths, extractPatchWrittenPaths } from '../../runtime/apply-patch-paths.js';
import type { LspDocumentSymbol, LspLocation, LspSymbolInformation } from './lsp-client.js';
import { displayPathRelative, formatDiagnosticLine, type LspManager } from './lsp-manager.js';

const SYMBOL_KINDS: Record<number, string> = {
  1: 'File', 2: 'Module', 3: 'Namespace', 4: 'Package', 5: 'Class', 6: 'Method', 7: 'Property',
  8: 'Field', 9: 'Constructor', 10: 'Enum', 11: 'Interface', 12: 'Function', 13: 'Variable',
  14: 'Constant', 15: 'String', 16: 'Number', 17: 'Boolean', 18: 'Array', 19: 'Object',
  20: 'Key', 21: 'Null', 22: 'EnumMember', 23: 'Struct', 24: 'Event', 25: 'Operator', 26: 'TypeParam',
};

const MAX_REFERENCES = 100;
const MAX_DIAGNOSTICS = 50;

/** Resolve a 1-based character column on `lineText`, using `symbol` when `character` is omitted. */
function resolveCharacter(lineText: string, character?: number, symbol?: string): number {
  if (typeof character === 'number' && Number.isFinite(character) && character >= 1) {
    return Math.trunc(character) - 1;
  }
  if (symbol) {
    const idx = lineText.indexOf(symbol);
    if (idx !== -1) return idx;
  }
  // Default to the first non-whitespace character on the line
  const firstNonWs = lineText.search(/\S/);
  return firstNonWs >= 0 ? firstNonWs : 0;
}

async function readLinePreview(uri: string, zeroBasedLine: number, cache: Map<string, string[]>): Promise<string> {
  try {
    const filePath = fileURLToPath(uri);
    let lines = cache.get(filePath);
    if (!lines) {
      const content = await readFile(filePath, 'utf8');
      lines = content.split('\n');
      cache.set(filePath, lines);
    }
    const text = (lines[zeroBasedLine] ?? '').trim();
    return text.length > 200 ? `${text.slice(0, 200)}…` : text;
  } catch {
    return '';
  }
}

async function formatLocations(locations: readonly LspLocation[], cwd: string, limit: number): Promise<string> {
  if (locations.length === 0) return 'No results found.';
  const cache = new Map<string, string[]>();
  const shown = locations.slice(0, limit);
  const lines: string[] = [];
  for (const loc of shown) {
    const rel = displayPathRelative(loc.uri, cwd);
    const lineNum = loc.range.start.line + 1;
    const colNum = loc.range.start.character + 1;
    const preview = await readLinePreview(loc.uri, loc.range.start.line, cache);
    lines.push(preview ? `${rel}:${lineNum}:${colNum}: ${preview}` : `${rel}:${lineNum}:${colNum}`);
  }
  if (locations.length > shown.length) {
    lines.push(`…and ${locations.length - shown.length} more.`);
  }
  return lines.join('\n');
}

function formatSymbols(items: readonly (LspDocumentSymbol | LspSymbolInformation)[]): string {
  if (items.length === 0) return 'No symbols found.';
  const out: string[] = [];
  const walk = (sym: LspDocumentSymbol, depth: number) => {
    const kind = SYMBOL_KINDS[sym.kind] ?? 'Symbol';
    const start = sym.range.start.line + 1;
    const end = sym.range.end.line + 1;
    const range = start === end ? `L${start}` : `L${start}-L${end}`;
    out.push(`${'  '.repeat(depth)}${kind} ${sym.name} (${range})`);
    for (const child of sym.children ?? []) walk(child, depth + 1);
  };
  for (const item of items) {
    if ('range' in item) {
      walk(item, 0);
    } else {
      const kind = SYMBOL_KINDS[item.kind] ?? 'Symbol';
      const line = item.location.range.start.line + 1;
      const container = item.containerName ? ` in ${item.containerName}` : '';
      out.push(`${kind} ${item.name}${container} (L${line})`);
    }
  }
  return out.join('\n');
}

/**
 * Read-only code intelligence tool backed by lazily-started language servers (TypeScript/JavaScript and Swift).
 * Purely observational (`effect: 'none'`).
 */
export function createLspTool(manager: LspManager): ModuleTool {
  return {
    ...defineTool({
      name: 'lsp',
      description: 'Semantic code intelligence via Language Server Protocol (built-in presets for TypeScript/JavaScript, Swift, Rust, Go, Python, C/C++, plus optional ~/.wivyn/lsp.json overrides). '
        + 'Actions: `definition` (jump to symbol definition), `references` (find all usages), `symbols` (file outline), '
        + 'and `diagnostics` (compiler/type errors and warnings for a file). Line and character coordinates are 1-based; '
        + 'for `definition`/`references`, you may pass `symbol` instead of `character` to locate the column automatically.',
      parameters: Type.Object({
        action: Type.Union([
          Type.Literal('definition'),
          Type.Literal('references'),
          Type.Literal('symbols'),
          Type.Literal('diagnostics'),
        ], { description: 'LSP query to run' }),
        path: Type.String({ minLength: 1, maxLength: 4096, description: 'File path (relative to working directory or absolute)' }),
        line: Type.Optional(Type.Integer({ minimum: 1, description: '1-based line number (required for definition and references)' })),
        character: Type.Optional(Type.Integer({ minimum: 1, description: '1-based column number (optional if symbol is given)' })),
        symbol: Type.Optional(Type.String({ minLength: 1, maxLength: 200, description: 'Symbol name on `line` to auto-locate its column when `character` is omitted' })),
      }),
      replay: 'safe',
      async execute({ action, path, line, character, symbol }, api) {
        const cwd = api.env?.cwd;
        if (!cwd) throw new Error('this conversation has no environment for LSP');
        const absPath = resolve(cwd, path);
        const text = await readFile(absPath, 'utf8');
        const lookup = await manager.lookupClient(absPath, cwd, { requireProjectMarker: false });
        if (lookup.status === 'unsupported') {
          return {
            output: [{ type: 'text', text: `No language server is configured for ${path}. You can add custom servers in ~/.wivyn/lsp.json.` }],
          };
        }
        if (lookup.status === 'missing_binary') {
          const hint = manager.formatMissingHint(lookup.spec, lookup.root, { oncePerProject: false })!;
          return {
            output: [{ type: 'text', text: hint }],
          };
        }

        const { uri, changed, diagSeqBefore } = await lookup.client.syncDocument(absPath, lookup.languageId, text);

        if (action === 'symbols') {
          const symbols = await lookup.client.documentSymbols(uri);
          return { output: [{ type: 'text', text: formatSymbols(symbols) }], details: { count: symbols.length } };
        }

        if (action === 'diagnostics') {
          const items = await lookup.client.getDiagnostics(uri, {
            waitForUpdateAfter: changed ? diagSeqBefore : undefined,
            timeoutMs: 4000,
          });
          if (items.length === 0) {
            return { output: [{ type: 'text', text: `No diagnostics for ${path}.` }], details: { count: 0 } };
          }
          const shown = items.slice(0, MAX_DIAGNOSTICS);
          const extra = items.length > shown.length ? `\n…and ${items.length - shown.length} more.` : '';
          return {
            output: [{ type: 'text', text: `${shown.map(d => formatDiagnosticLine(d, displayPathRelative(absPath, cwd))).join('\n')}${extra}` }],
            details: { count: items.length },
          };
        }

        if (typeof line !== 'number' || !Number.isFinite(line) || line < 1) {
          throw new Error(`LSP action '${action}' requires a 1-based line number.`);
        }
        const fileLines = text.split('\n');
        const zeroLine = Math.trunc(line) - 1;
        if (zeroLine >= fileLines.length) {
          throw new Error(`Line ${line} is beyond end of file (${fileLines.length} lines total).`);
        }
        const zeroChar = resolveCharacter(fileLines[zeroLine] ?? '', character, symbol);
        const position = { line: zeroLine, character: zeroChar };

        if (action === 'definition') {
          const locs = await lookup.client.definition(uri, position);
          return { output: [{ type: 'text', text: await formatLocations(locs, cwd, 20) }], details: { count: locs.length } };
        }

        const refs = await lookup.client.references(uri, position, true);
        return { output: [{ type: 'text', text: await formatLocations(refs, cwd, MAX_REFERENCES) }], details: { count: refs.length } };
      },
    }),
    effect: 'none',
  };
}

/**
 * Wrap a file-writing tool (`apply_patch`, or any `effect: 'files'` tool) so successful mutations on
 * supported project files automatically append compact LSP diagnostics (errors + newly introduced
 * warnings) to the tool result. Never throws or blocks on LSP failure, and preserves `effect: 'files'`
 * and `details.diff`.
 */
export function wrapFileWriteWithDiagnostics(tool: ModuleTool, manager: LspManager): ModuleTool {
  return {
    ...tool,
    async execute(args, api, context) {
      const cwd = api.env?.cwd;
      const candidatePaths =
        tool.name === APPLY_PATCH_TOOL_NAME
          ? extractPatchWrittenPaths(
              args && typeof args === 'object'
                ? typeof (args as { patch?: unknown }).patch === 'string'
                  ? (args as { patch: string }).patch
                  : typeof (args as { input?: unknown }).input === 'string'
                    ? (args as { input: string }).input
                    : ''
                : '',
            )
          : extractFileToolPaths(tool.name, args);

      const baselines =
        cwd && candidatePaths.length > 0
          ? await Promise.all(
              candidatePaths.map(async filePath => ({
                filePath,
                baseline: await manager.snapshotBaseline(filePath, cwd).catch(() => null),
              })),
            )
          : [];

      const result = await tool.execute(args, api, context);
      if (result.kind === 'sleep' || result.kind === 'wait') return result;
      if (result.isError || !cwd || baselines.length === 0) return result;

      const diagNotes: string[] = [];
      for (const { filePath, baseline } of baselines) {
        const note = await manager.diagnosticsAfterWrite(filePath, cwd, baseline);
        if (note) diagNotes.push(note);
      }
      if (diagNotes.length === 0) return result;
      const diagNote = diagNotes.join('\n\n');

      const output = Array.isArray(result.output) ? [...result.output] : [];
      const firstTextIdx = output.findIndex(part => part.type === 'text');
      if (firstTextIdx >= 0) {
        const current = output[firstTextIdx] as { type: 'text'; text: string };
        output[firstTextIdx] = { type: 'text', text: `${current.text}\n\n${diagNote}` };
      } else {
        output.push({ type: 'text', text: diagNote });
      }
      return { ...result, output };
    },
  };
}
