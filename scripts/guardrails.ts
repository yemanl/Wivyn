/**
 * Deterministic engineering guardrails for Wivyn (`pnpm check:guardrails`).
 *
 * Hard rules fail on any violation. Ratchet rules enforce a zero budget on all new files
 * and prevent existing debt in tracked files from growing while refactoring clears it down to zero.
 */
import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join, relative, resolve } from 'node:path';

export type Violation = {
  rule: string;
  file: string;
  line?: number;
  message: string;
  fix: string;
};

export type RatchetBaseline = {
  tsMinifiedLines: Record<string, number>;
  swiftRawFonts: Record<string, number>;
  swiftRawColors: Record<string, number>;
  swiftRawAnimations: Record<string, number>;
  swiftUnsafeEscapes: Record<string, number>;
  fileLineBudgets: Record<string, number>;
};

export type GuardrailReport = {
  violations: Violation[];
  measured: RatchetBaseline;
  tightenable: Array<{ bucket: keyof RatchetBaseline; file: string; baseline: number; actual: number }>;
};

export const MAX_NEW_FILE_LINES = 550;
export const MAX_TS_LINE_LENGTH = 220;

const EMPTY_BASELINE: RatchetBaseline = {
  tsMinifiedLines: {},
  swiftRawFonts: {},
  swiftRawColors: {},
  swiftRawAnimations: {},
  swiftUnsafeEscapes: {},
  fileLineBudgets: {},
};

const SKIP_DIRS = new Set(['node_modules', 'dist', '.build', '.git', 'DerivedData']);

async function walkFiles(dir: string, predicate: (rel: string) => boolean, root: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const results: string[] = [];
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await walkFiles(full, predicate, root)));
    } else if (entry.isFile()) {
      const rel = relative(root, full).replaceAll('\\', '/');
      if (predicate(rel)) results.push(rel);
    }
  }
  return results.sort();
}

function isProductionTs(rel: string): boolean {
  if (!rel.endsWith('.ts')) return false;
  if (rel.endsWith('.test.ts') || rel.endsWith('.d.ts')) return false;
  return rel.startsWith('apps/core/src/') || rel.startsWith('packages/protocol/src/');
}

function isProductionSwift(rel: string): boolean {
  if (!rel.endsWith('.swift')) return false;
  if (rel.endsWith('Protocol.generated.swift')) return false;
  if (rel.includes('/Tests/')) return false;
  return rel.startsWith('apps/macos/Wivyn/') || rel.startsWith('apps/macos/WivynKit/Sources/');
}

function stripLineComment(line: string): string {
  const idx = line.indexOf('//');
  if (idx === -1) return line;
  // Avoid clipping URLs like `https://...`
  if (idx > 0 && line[idx - 1] === ':') return line;
  return line.slice(0, idx);
}

function countPatternMatches(lines: readonly string[], pattern: RegExp): number {
  let count = 0;
  for (const raw of lines) {
    const code = stripLineComment(raw);
    const matches = code.match(pattern);
    if (matches) count += matches.length;
  }
  return count;
}

function countMinifiedTsLines(lines: readonly string[]): number {
  let count = 0;
  let inTemplateString = false;
  for (const raw of lines) {
    const trimmed = raw.trim();
    const backticks = (raw.match(/(?<!\\)`/g) ?? []).length;
    const wasInTemplate = inTemplateString;
    if (backticks % 2 === 1) inTemplateString = !inTemplateString;
    if (wasInTemplate) continue;
    if (trimmed.length <= MAX_TS_LINE_LENGTH) continue;
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;
    if (trimmed.startsWith('import ') || trimmed.startsWith('export type ')) continue;
    if (trimmed.includes('http://') || trimmed.includes('https://')) continue;
    // Skip pure string-literal / SQL prompt lines
    if (/^(?:return\s+)?['"`].*['"`][;,]?$/.test(trimmed)) continue;
    count++;
  }
  return count;
}

function evaluateRatchetBucket(
  bucket: keyof RatchetBaseline,
  rule: string,
  measured: Record<string, number>,
  baseline: Record<string, number>,
  describe: (file: string, actual: number, allowed: number) => { message: string; fix: string },
  violations: Violation[],
  tightenable: GuardrailReport['tightenable'],
): void {
  const allFiles = new Set([...Object.keys(measured), ...Object.keys(baseline)]);
  for (const file of [...allFiles].sort()) {
    const actual = measured[file] ?? 0;
    const allowed = baseline[file] ?? 0;
    if (actual > allowed) {
      const detail = describe(file, actual, allowed);
      violations.push({ rule, file, message: detail.message, fix: detail.fix });
    } else if (actual < allowed) {
      tightenable.push({ bucket, file, baseline: allowed, actual });
    }
  }
}

export async function runGuardrails(
  root: string,
  baseline: RatchetBaseline = EMPTY_BASELINE,
): Promise<GuardrailReport> {
  const violations: Violation[] = [];
  const tightenable: GuardrailReport['tightenable'] = [];
  const measured: RatchetBaseline = {
    tsMinifiedLines: {},
    swiftRawFonts: {},
    swiftRawColors: {},
    swiftRawAnimations: {},
    swiftUnsafeEscapes: {},
    fileLineBudgets: {},
  };

  const tsFiles = [
    ...(await walkFiles(join(root, 'apps/core/src'), isProductionTs, root)),
    ...(await walkFiles(join(root, 'packages/protocol/src'), isProductionTs, root)),
  ];

  for (const rel of tsFiles) {
    const content = await readFile(join(root, rel), 'utf8');
    const lines = content.split('\n');

    if (lines.length > MAX_NEW_FILE_LINES) {
      measured.fileLineBudgets[rel] = lines.length;
    }

    const minified = countMinifiedTsLines(lines);
    if (minified > 0) measured.tsMinifiedLines[rel] = minified;

    const isCoreModule = rel.startsWith('apps/core/src/modules/') && rel !== 'apps/core/src/modules/index.ts';
    const moduleName = isCoreModule ? rel.split('/')[4] : undefined;
    const isCoreRuntime = rel.startsWith('apps/core/src/runtime/') && rel !== 'apps/core/src/runtime/serve.ts';

    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i]!;
      const code = stripLineComment(raw);
      const lineNo = i + 1;

      if (isCoreModule && /\bDate\.now\s*\(/.test(code)) {
        violations.push({
          rule: 'core-no-date-now',
          file: rel,
          line: lineNo,
          message: 'Direct Date.now() call inside a core module bypasses the controlled runtime clock.',
          fix: 'Read time through `ctx.now()` (or inject `now: () => number = systemNow` from `../../runtime/clock.js`).',
        });
      }

      if (isCoreModule && moduleName) {
        const siblingMatch = /\bfrom\s+['"]\.\.\/(?!\.\.)([^/'"]+)\//.exec(code);
        if (siblingMatch && siblingMatch[1] !== moduleName && !/^\s*import\s+type\b/.test(code)) {
          violations.push({
            rule: 'core-no-cross-module-value-import',
            file: rel,
            line: lineNo,
            message: `Module "${moduleName}" value-imports sibling module "${siblingMatch[1]}".`,
            fix: `Collaborate through \`ctx.use('${siblingMatch[1]}')\` or move shared pure utilities/errors/schemas into \`apps/core/src/runtime/\`.`,
          });
        }
      }

      if (isCoreRuntime && /['"]\.\.\/modules\//.test(code)) {
        violations.push({
          rule: 'core-no-runtime-module-leak',
          file: rel,
          line: lineNo,
          message: 'Runtime code imports directly from `../modules/`.',
          fix: 'Keep `apps/core/src/runtime/` module-agnostic; use structural types or contribution points instead.',
        });
      }

      if (/@ts-ignore|@ts-expect-error|\bas\s+any\b/.test(raw)) {
        violations.push({
          rule: 'ts-no-type-escape',
          file: rel,
          line: lineNo,
          message: 'Type-system escape hatch (`@ts-ignore`, `@ts-expect-error`, or `as any`) found in production code.',
          fix: 'Model the type properly or narrow at the system boundary with Zod/type guards instead of suppressing the compiler.',
        });
      }

      if (/\bVINE_ERROR\b/.test(code)) {
        violations.push({
          rule: 'no-legacy-aliases',
          file: rel,
          line: lineNo,
          message: 'Retired internal alias `VINE_ERROR` found in production code.',
          fix: 'Use plain industry names (ADR-0019) such as `MODULE_ERROR_BRAND`.',
        });
      }
    }
  }

  const swiftFiles = await walkFiles(join(root, 'apps/macos'), isProductionSwift, root);
  const swiftAccessibilityIds = new Set<string>();
  const swiftAccessibilityPrefixes = new Set<string>();

  for (const rel of swiftFiles) {
    const content = await readFile(join(root, rel), 'utf8');
    const lines = content.split('\n');
    const fileName = basename(rel);

    // Collect accessibility IDs (literal and interpolated prefixes) for feature-map drift checks.
    for (const match of content.matchAll(
      /(?:(?:accessibilityIdentifier|accessibilityId|setAccessibilityIdentifier)\s*(?:\(|:\s*)|identifier:\s*\{\s*)"([^"]+)"/g,
    )) {
      const rawId = match[1]!;
      const interpIndex = rawId.indexOf('\\(');
      if (interpIndex >= 0) {
        const prefix = rawId.slice(0, interpIndex);
        if (prefix) swiftAccessibilityPrefixes.add(prefix);
      } else {
        swiftAccessibilityIds.add(rawId);
      }
    }

    if (lines.length > MAX_NEW_FILE_LINES) {
      measured.fileLineBudgets[rel] = lines.length;
    }

    const unsafeEscapes = countPatternMatches(
      lines,
      /\btry!|\bas!|nonisolated\(unsafe\)|DispatchQueue\.main\.async\b|swiftlint:disable/g,
    );
    if (unsafeEscapes > 0) measured.swiftUnsafeEscapes[rel] = unsafeEscapes;

    if (rel.startsWith('apps/macos/Wivyn/') && fileName !== 'Theme.swift' && fileName !== 'DesignFixtures.swift') {
      const rawFonts = countPatternMatches(lines, /\.font\(\.system\(size:\s*[0-9]/g);
      if (rawFonts > 0) measured.swiftRawFonts[rel] = rawFonts;

      const rawColors = countPatternMatches(lines, /\bColor\.(black|white)\b|\bNSColor\.white\b|\bNSColor\(srgbRed:/g);
      if (rawColors > 0) measured.swiftRawColors[rel] = rawColors;

      if (fileName !== 'Motion.swift' && fileName !== 'MotionLab.swift') {
        const rawAnims = countPatternMatches(lines, /(?<!Motion)\.(spring|easeOut|easeIn|easeInOut)\s*\(/g);
        if (rawAnims > 0) measured.swiftRawAnimations[rel] = rawAnims;
      }
    }
  }

  // Verify .wivyn/feature-map.json file references and scripts/gui-smoke.ts Swift accessibility IDs.
  const featureMapPath = join(root, '.wivyn/feature-map.json');
  const featureMapRaw = await readFile(featureMapPath, 'utf8').catch(() => null);
  if (featureMapRaw !== null) {
    try {
      const parsed = JSON.parse(featureMapRaw) as {
        screens?: Array<{
          id?: string;
          screenshot?: string;
          darkScreenshot?: string;
          terms?: Array<{
            id?: string;
            parentId?: string;
            term?: string;
            files?: string[];
            closeup?: string;
            states?: Array<{ screenshot?: string }>;
          }>;
        }>;
      };
      const checkAsset = (assetPath: string, ownerDesc: string) => {
        const fromWivyn = resolve(root, '.wivyn', assetPath);
        const fromRoot = resolve(root, assetPath);
        if (!existsSync(fromWivyn) && !existsSync(fromRoot)) {
          violations.push({
            rule: 'feature-map-drift',
            file: '.wivyn/feature-map.json',
            message: `Image asset \`${assetPath}\` referenced by ${ownerDesc} does not exist.`,
            fix: 'Update .wivyn/feature-map.json or recapture the missing screenshot.',
          });
        }
      };
      for (const screen of parsed.screens ?? []) {
        if (screen.screenshot) checkAsset(screen.screenshot, `screen \`${screen.id ?? 'unknown'}\``);
        if (screen.darkScreenshot) checkAsset(screen.darkScreenshot, `screen \`${screen.id ?? 'unknown'}\` darkScreenshot`);
        const termIds = new Set((screen.terms ?? []).map(t => t.id).filter((id): id is string => Boolean(id)));
        for (const term of screen.terms ?? []) {
          if (term.parentId && (term.parentId === term.id || !termIds.has(term.parentId))) {
            violations.push({
              rule: 'feature-map-drift',
              file: '.wivyn/feature-map.json',
              message: `Term \`${term.term ?? term.id ?? 'unknown'}\` references unknown parentId \`${term.parentId}\`.`,
              fix: 'Point parentId to a valid term id within the same screen or remove parentId.',
            });
          }
          if (term.closeup) checkAsset(term.closeup, `term \`${term.term ?? term.id ?? 'unknown'}\` closeup`);
          for (const state of term.states ?? []) {
            if (state.screenshot) checkAsset(state.screenshot, `term \`${term.term ?? term.id ?? 'unknown'}\` state`);
          }
          for (const relPath of term.files ?? []) {
            if (!existsSync(resolve(root, relPath))) {
              violations.push({
                rule: 'feature-map-drift',
                file: '.wivyn/feature-map.json',
                message: `Source file \`${relPath}\` referenced by term \`${term.term ?? term.id ?? 'unknown'}\` does not exist.`,
                fix: 'Update .wivyn/feature-map.json to match current file paths (or run /feature-map).',
              });
            }
          }
        }
      }
    } catch {
      violations.push({
        rule: 'feature-map-drift',
        file: '.wivyn/feature-map.json',
        message: '.wivyn/feature-map.json is not valid JSON.',
        fix: 'Fix JSON syntax in .wivyn/feature-map.json (or run /feature-map).',
      });
    }
  }

  if (swiftAccessibilityIds.size > 0 || swiftAccessibilityPrefixes.size > 0) {
    const hasSwiftId = (id: string): boolean => {
      if (swiftAccessibilityIds.has(id)) return true;
      for (const prefix of swiftAccessibilityPrefixes) {
        if (id.startsWith(prefix)) return true;
      }
      return false;
    };

    const smokePath = join(root, 'scripts/gui-smoke.ts');
    const smokeContent = await readFile(smokePath, 'utf8').catch(() => null);
    if (smokeContent !== null) {
      const smokeLines = smokeContent.split('\n');
      for (let i = 0; i < smokeLines.length; i++) {
        const line = smokeLines[i]!;
        for (const match of line.matchAll(
          /\b(?:clickId|typeId|findTokenById)\([^,]+,\s*(?:[^,]+,\s*)?'([a-zA-Z0-9._-]+)'/g,
        )) {
          const id = match[1]!;
          if (!hasSwiftId(id)) {
            violations.push({
              rule: 'feature-map-drift',
              file: 'scripts/gui-smoke.ts',
              line: i + 1,
              message: `GUI smoke references accessibility ID '${id}', which does not exist in apps/macos/Wivyn/**/*.swift.`,
              fix: 'Update scripts/gui-smoke.ts to match the current `.accessibilityIdentifier(...)` in Swift.',
            });
          }
        }
      }
    }
  }

  evaluateRatchetBucket(
    'tsMinifiedLines',
    'ts-no-minified-lines',
    measured.tsMinifiedLines,
    baseline.tsMinifiedLines,
    (_file, actual, allowed) => ({
      message: `Found ${actual} minified/overlong TS code line(s) (> ${MAX_TS_LINE_LENGTH} chars); budget is ${allowed}.`,
      fix: 'Break dense one-liners into readable multi-line statements and format with `pnpm format`.',
    }),
    violations,
    tightenable,
  );

  evaluateRatchetBucket(
    'swiftRawFonts',
    'swift-design-tokens-font',
    measured.swiftRawFonts,
    baseline.swiftRawFonts,
    (_file, actual, allowed) => ({
      message: `Found ${actual} hardcoded \`.font(.system(size: ...))\` call(s); budget is ${allowed}.`,
      fix: 'Use semantic typography or icon-size tokens from `Theme.swift` (`Typeface` / `Metrics`).',
    }),
    violations,
    tightenable,
  );

  evaluateRatchetBucket(
    'swiftRawColors',
    'swift-design-tokens-color',
    measured.swiftRawColors,
    baseline.swiftRawColors,
    (_file, actual, allowed) => ({
      message: `Found ${actual} hardcoded raw Color/NSColor literal(s); budget is ${allowed}.`,
      fix: 'Reference semantic colours from `Palette` in `Theme.swift` (ADR-0019).',
    }),
    violations,
    tightenable,
  );

  evaluateRatchetBucket(
    'swiftRawAnimations',
    'swift-design-tokens-motion',
    measured.swiftRawAnimations,
    baseline.swiftRawAnimations,
    (_file, actual, allowed) => ({
      message: `Found ${actual} raw animation curve(s) bypassing Motion.swift; budget is ${allowed}.`,
      fix: 'Use canonical springs/fades from `Motion.swift` so Reduce Motion and motion tuning apply uniformly.',
    }),
    violations,
    tightenable,
  );

  evaluateRatchetBucket(
    'swiftUnsafeEscapes',
    'swift-no-unsafe-escapes',
    measured.swiftUnsafeEscapes,
    baseline.swiftUnsafeEscapes,
    (_file, actual, allowed) => ({
      message: `Found ${actual} unsafe Swift escape(s) (\`try!\`, \`as!\`, \`nonisolated(unsafe)\`, \`DispatchQueue.main.async\`); budget is ${allowed}.`,
      fix: 'Handle errors/casts safely and use Swift structured concurrency (`@MainActor` / `Task`) instead of legacy GCD escapes.',
    }),
    violations,
    tightenable,
  );

  evaluateRatchetBucket(
    'fileLineBudgets',
    'file-size-budget',
    measured.fileLineBudgets,
    baseline.fileLineBudgets,
    (_file, actual, allowed) => ({
      message: `File has ${actual} lines, exceeding ${allowed === 0 ? `the ${MAX_NEW_FILE_LINES}-line limit for new files` : `its ratchet budget of ${allowed} lines`}.`,
      fix: 'Extract cohesive helpers or domain units into separate focused files rather than growing a god file.',
    }),
    violations,
    tightenable,
  );

  return { violations, measured, tightenable };
}

function tightenBaseline(current: RatchetBaseline, measured: RatchetBaseline): RatchetBaseline {
  const next: RatchetBaseline = {
    tsMinifiedLines: {},
    swiftRawFonts: {},
    swiftRawColors: {},
    swiftRawAnimations: {},
    swiftUnsafeEscapes: {},
    fileLineBudgets: {},
  };
  for (const key of Object.keys(next) as Array<keyof RatchetBaseline>) {
    for (const [file, value] of Object.entries(measured[key]).sort(([a], [b]) => a.localeCompare(b))) {
      const prev = current[key][file];
      const tightened = prev === undefined ? value : Math.min(prev, value);
      if (tightened > 0) next[key][file] = tightened;
    }
  }
  return next;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename);

if (isMain) {
  const root = resolve(import.meta.dirname, '..');
  const baselinePath = join(root, 'scripts', 'guardrails-baseline.json');
  const args = new Set(process.argv.slice(2));
  const initBaseline = args.has('--init-baseline');
  const tighten = args.has('--tighten-baseline');

  const currentBaseline: RatchetBaseline = initBaseline
    ? EMPTY_BASELINE
    : JSON.parse(await readFile(baselinePath, 'utf8'));

  const report = await runGuardrails(root, currentBaseline);

  if (initBaseline) {
    await writeFile(baselinePath, `${JSON.stringify(report.measured, null, 2)}\n`);
    console.log(`Initialized ${relative(root, baselinePath)}.`);
    process.exit(0);
  }

  if (tighten) {
    if (report.violations.length > 0) {
      for (const v of report.violations) {
        const loc = v.line ? `${v.file}:${v.line}` : v.file;
        console.error(`[${v.rule}] ${loc}\n  Problem: ${v.message}\n  Fix:     ${v.fix}`);
      }
      console.error(`\nRefusing to tighten baseline while ${report.violations.length} violation(s) remain.`);
      process.exit(1);
    }
    const next = tightenBaseline(currentBaseline, report.measured);
    await writeFile(baselinePath, `${JSON.stringify(next, null, 2)}\n`);
    console.log(`Tightened ${relative(root, baselinePath)} (${report.tightenable.length} budget(s) reduced).`);
    process.exit(0);
  }

  if (report.violations.length > 0) {
    for (const v of report.violations) {
      const loc = v.line ? `${v.file}:${v.line}` : v.file;
      console.error(`[${v.rule}] ${loc}\n  Problem: ${v.message}\n  Fix:     ${v.fix}`);
    }
    console.error(`\nGuardrails failed with ${report.violations.length} violation(s).`);
    process.exit(1);
  }

  if (report.tightenable.length > 0) {
    console.log(
      `Guardrails passed (${report.tightenable.length} ratchet budget(s) can be tightened via \`pnpm check:guardrails -- --tighten-baseline\`).`,
    );
  } else {
    console.log('Guardrails passed (0 violations).');
  }
}
