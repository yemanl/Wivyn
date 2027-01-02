import { readFile, stat } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  FeatureMapDocumentSchema,
  FeatureMapResultSchema,
  FeatureMapSummarySchema,
  featureMap,
  serve,
  type FeatureMapDiagnostics,
  type FeatureMapDocument,
  type FeatureMapResult,
  type FeatureMapSummary,
  type FeatureTerm,
} from '@wivyn/protocol';
import { defineModule, section } from '../../runtime/module.js';

const FEATURE_MAP_REL_PATH = join('.wivyn', 'feature-map.json');
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_PROMPT_CHARS = 7_500;
const ALLOWED_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.heic']);

export type FeatureMapApi = {
  load(cwd: string): Promise<FeatureMapResult>;
  list(cwds: string[]): Promise<FeatureMapSummary[]>;
};

declare module '../../runtime/module.js' {
  interface ModuleApis {
    'feature-map': FeatureMapApi;
  }
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel.length > 0 && !rel.startsWith('..') && !isAbsolute(rel);
}

async function resolveSafeAsset(root: string, rawPath: string): Promise<string | undefined> {
  const trimmed = rawPath.trim();
  if (!trimmed || isAbsolute(trimmed)) return undefined;
  const candidates = [resolve(join(root, '.wivyn'), trimmed), resolve(root, trimmed)];
  for (const candidate of candidates) {
    if (!isInside(root, candidate)) continue;
    if (!ALLOWED_IMAGE_EXTS.has(extname(candidate).toLowerCase())) continue;
    const info = await stat(candidate).catch(() => null);
    if (info?.isFile()) return candidate;
  }
  return undefined;
}

async function verifyProjectFile(root: string, rawPath: string): Promise<boolean> {
  const trimmed = rawPath.trim();
  if (!trimmed || isAbsolute(trimmed)) return false;
  const candidate = resolve(root, trimmed);
  if (!isInside(root, candidate)) return false;
  const info = await stat(candidate).catch(() => null);
  return info !== null && (info.isFile() || info.isDirectory());
}

function formatValidationError(error: unknown): string {
  if (error && typeof error === 'object' && 'issues' in error && Array.isArray((error as { issues: unknown[] }).issues)) {
    const issues = (error as { issues: Array<{ path?: (string | number)[]; message?: string }> }).issues.slice(0, 3);
    return issues
      .map(issue => {
        const at = issue.path?.length ? `${issue.path.join('.')}: ` : '';
        return `${at}${issue.message ?? 'invalid value'}`;
      })
      .join('; ')
      .slice(0, 950);
  }
  if (error instanceof Error) return error.message.slice(0, 950);
  return 'Invalid feature-map.json';
}

function formatTermLine(item: FeatureTerm, depth: number): string {
  const indent = '  '.repeat(Math.min(depth, 4));
  const label = item.label ? ` (${item.label})` : '';
  const aliases = item.aliases?.length ? ` [aka: ${item.aliases.join(', ')}]` : '';
  const files = item.files?.length ? ` — files: ${item.files.slice(0, 3).join(', ')}` : '';
  const a11y = item.accessibilityIds?.length ? ` [id: ${item.accessibilityIds.slice(0, 2).join(', ')}]` : '';
  return `${indent}- ${item.term}${label}${aliases}: ${item.summary}${files}${a11y}`;
}

export function formatFeatureMapPromptSection(document: FeatureMapDocument): string {
  const lines: string[] = [
    'Project Feature Map (.wivyn/feature-map.json) — hierarchical UI anatomy and shared terminology for this workspace. When the owner refers to any term below, map directly to the corresponding component, hierarchy, and files:',
  ];
  let totalTerms = 0;
  let currentLength = lines[0]!.length;
  let truncated = false;

  for (const screen of document.screens) {
    if (screen.terms.length === 0) continue;
    const header = `\n[${screen.name}]${screen.summary ? ` — ${screen.summary}` : ''}`;
    if (currentLength + header.length > MAX_PROMPT_CHARS) {
      truncated = true;
      break;
    }
    lines.push(header);
    currentLength += header.length;

    const byId = new Map(screen.terms.map(t => [t.id, t]));
    const childrenByParent = new Map<string, FeatureTerm[]>();
    const roots: FeatureTerm[] = [];

    for (const term of screen.terms) {
      if (term.parentId && term.parentId !== term.id && byId.has(term.parentId)) {
        const list = childrenByParent.get(term.parentId) ?? [];
        list.push(term);
        childrenByParent.set(term.parentId, list);
      } else {
        roots.push(term);
      }
    }

    const visited = new Set<string>();
    const emitNode = (term: FeatureTerm, depth: number) => {
      if (truncated || visited.has(term.id)) return;
      visited.add(term.id);
      totalTerms += 1;
      const row = formatTermLine(term, depth);
      if (currentLength + row.length + 1 > MAX_PROMPT_CHARS) {
        truncated = true;
        return;
      }
      lines.push(row);
      currentLength += row.length + 1;

      const children = childrenByParent.get(term.id);
      if (children) {
        for (const child of children) {
          emitNode(child, depth + 1);
          if (truncated) return;
        }
      }
    };

    for (const rootTerm of roots) {
      emitNode(rootTerm, 0);
      if (truncated) break;
    }
    // Emit any remaining terms involved in a cycle so nothing disappears silently.
    for (const term of screen.terms) {
      if (!visited.has(term.id)) {
        emitNode(term, 0);
        if (truncated) break;
      }
    }
    if (truncated) break;
  }

  if (totalTerms === 0) return '';
  if (truncated) {
    lines.push('… (additional terms omitted; read .wivyn/feature-map.json for the complete anatomy)');
  }
  return lines.join('\n');
}

export async function loadFeatureMap(cwd: string): Promise<FeatureMapResult> {
  const root = resolve(cwd);
  const mapPath = join(root, FEATURE_MAP_REL_PATH);
  const info = await stat(mapPath).catch(() => null);
  if (!info || !info.isFile()) {
    return FeatureMapResultSchema.parse({ cwd, exists: false, path: mapPath });
  }
  if (info.size > MAX_FILE_BYTES) {
    return FeatureMapResultSchema.parse({
      cwd,
      exists: true,
      path: mapPath,
      error: `feature-map.json exceeds ${Math.round(MAX_FILE_BYTES / 1024)} KB limit`,
    });
  }

  let parsedJson: unknown;
  try {
    const raw = await readFile(mapPath, 'utf8');
    parsedJson = JSON.parse(raw);
  } catch (error) {
    return FeatureMapResultSchema.parse({
      cwd,
      exists: true,
      path: mapPath,
      error: `JSON parse error: ${formatValidationError(error)}`,
    });
  }

  const checked = FeatureMapDocumentSchema.safeParse(parsedJson);
  if (!checked.success) {
    return FeatureMapResultSchema.parse({
      cwd,
      exists: true,
      path: mapPath,
      error: `Schema validation failed: ${formatValidationError(checked.error)}`,
    });
  }

  const document = checked.data;
  const resolvedScreenshots: Record<string, string> = {};
  const resolvedAssets: Record<string, string> = {};
  const assetRefs = new Set<string>();
  const fileRefs = new Set<string>();
  const orphanParents = new Set<string>();

  for (const screen of document.screens) {
    if (screen.screenshot) assetRefs.add(screen.screenshot);
    if (screen.darkScreenshot) assetRefs.add(screen.darkScreenshot);
    const termIds = new Set(screen.terms.map(t => t.id));

    for (const term of screen.terms) {
      if (term.parentId && (term.parentId === term.id || !termIds.has(term.parentId))) {
        orphanParents.add(`${screen.id}/${term.id}`);
      }
      if (term.closeup) assetRefs.add(term.closeup);
      for (const state of term.states ?? []) {
        if (state.screenshot) assetRefs.add(state.screenshot);
      }
      for (const relFile of term.files ?? []) {
        fileRefs.add(relFile);
      }
    }
  }

  const missingAssets: string[] = [];
  await Promise.all(
    Array.from(assetRefs).map(async rawAsset => {
      const resolvedPath = await resolveSafeAsset(root, rawAsset);
      if (resolvedPath) {
        resolvedAssets[rawAsset] = resolvedPath;
      } else {
        missingAssets.push(rawAsset);
      }
    }),
  );

  for (const screen of document.screens) {
    if (screen.screenshot && resolvedAssets[screen.screenshot]) {
      resolvedScreenshots[screen.id] = resolvedAssets[screen.screenshot]!;
    }
  }

  const missingFiles: string[] = [];
  await Promise.all(
    Array.from(fileRefs).map(async relFile => {
      const exists = await verifyProjectFile(root, relFile);
      if (!exists) missingFiles.push(relFile);
    }),
  );

  missingAssets.sort();
  missingFiles.sort();
  const diagnostics: FeatureMapDiagnostics = {
    missingFiles: missingFiles.slice(0, 200),
    missingAssets: missingAssets.slice(0, 200),
    orphanParents: Array.from(orphanParents).sort().slice(0, 200),
  };

  return FeatureMapResultSchema.parse({
    cwd,
    exists: true,
    path: mapPath,
    document,
    ...(Object.keys(resolvedScreenshots).length > 0 ? { resolvedScreenshots } : {}),
    ...(Object.keys(resolvedAssets).length > 0 ? { resolvedAssets } : {}),
    diagnostics,
  });
}

export async function summarizeFeatureMap(cwd: string): Promise<FeatureMapSummary> {
  const result = await loadFeatureMap(cwd);
  if (!result.exists) {
    return FeatureMapSummarySchema.parse({
      cwd,
      exists: false,
      screenCount: 0,
      termCount: 0,
    });
  }
  if (!result.document) {
    return FeatureMapSummarySchema.parse({
      cwd,
      exists: true,
      screenCount: 0,
      termCount: 0,
      ...(result.error ? { error: result.error } : {}),
    });
  }
  const termCount = result.document.screens.reduce((sum, s) => sum + s.terms.length, 0);
  const issueCount = result.diagnostics
    ? result.diagnostics.missingFiles.length +
      result.diagnostics.missingAssets.length +
      result.diagnostics.orphanParents.length
    : 0;
  return FeatureMapSummarySchema.parse({
    cwd,
    exists: true,
    screenCount: result.document.screens.length,
    termCount,
    ...(issueCount > 0 ? { issueCount } : {}),
    ...(result.document.updatedAt ? { updatedAt: result.document.updatedAt } : {}),
  });
}

/**
 * Feature Map: loads project-local `.wivyn/feature-map.json` UI anatomies for the native macOS
 * viewer and automatically injects a hierarchical terminology index into conversation prompts.
 */
export default defineModule(() => {
  async function load(cwd: string): Promise<FeatureMapResult> {
    return loadFeatureMap(cwd);
  }

  async function list(cwds: string[]): Promise<FeatureMapSummary[]> {
    return Promise.all(cwds.map(cwd => summarizeFeatureMap(cwd)));
  }

  return {
    name: 'feature-map',
    description: 'Project-local UI anatomy & terminology maps (.wivyn/feature-map.json).',
    sections: [
      section('feature_map', async ({ env }) => {
        if (!env?.cwd) return undefined;
        const result = await loadFeatureMap(env.cwd);
        if (!result.document) return undefined;
        return formatFeatureMapPromptSection(result.document) || undefined;
      }),
    ],
    methods: serve(featureMap, {
      load: async ({ cwd }) => load(cwd),
      list: async ({ cwds }) => list(cwds),
    }),
    api: { load, list } satisfies FeatureMapApi,
  };
});
