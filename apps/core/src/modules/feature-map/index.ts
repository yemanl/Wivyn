import { readFile, stat } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  FeatureMapDocumentSchema,
  FeatureMapResultSchema,
  FeatureMapSummarySchema,
  featureMap,
  serve,
  type FeatureMapDocument,
  type FeatureMapResult,
  type FeatureMapSummary,
} from '@wivyn/protocol';
import { defineModule, section } from '../../runtime/module.js';

const FEATURE_MAP_REL_PATH = join('.wivyn', 'feature-map.json');
const MAX_FILE_BYTES = 512 * 1024;
const MAX_PROMPT_CHARS = 6_000;
const ALLOWED_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.heic']);

export type FeatureMapApi = {
  load(cwd: string): Promise<FeatureMapResult>;
  list(cwds: string[]): Promise<FeatureMapSummary[]>;
};

declare module '../../runtime/module.js' {
  interface ModuleApis { 'feature-map': FeatureMapApi }
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel.length > 0 && !rel.startsWith('..') && !isAbsolute(rel);
}

async function resolveScreenshot(cwd: string, rawPath: string): Promise<string | undefined> {
  const trimmed = rawPath.trim();
  if (!trimmed || isAbsolute(trimmed)) return undefined;
  const root = resolve(cwd);
  const candidates = [
    resolve(join(root, '.wivyn'), trimmed),
    resolve(root, trimmed),
  ];
  for (const candidate of candidates) {
    if (!isInside(root, candidate)) continue;
    if (!ALLOWED_IMAGE_EXTS.has(extname(candidate).toLowerCase())) continue;
    const info = await stat(candidate).catch(() => null);
    if (info?.isFile()) return candidate;
  }
  return undefined;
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

export function formatFeatureMapPromptSection(document: FeatureMapDocument): string {
  const lines: string[] = [
    'Project Feature Map (.wivyn/feature-map.json) — shared UI terminology for this workspace. When the owner refers to any term below, map directly to the corresponding component and files:',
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

    for (const item of screen.terms) {
      totalTerms += 1;
      const label = item.label ? ` (${item.label})` : '';
      const aliases = item.aliases?.length ? ` [aka: ${item.aliases.join(', ')}]` : '';
      const files = item.files?.length ? ` — files: ${item.files.slice(0, 3).join(', ')}` : '';
      const row = `- ${item.term}${label}${aliases}: ${item.summary}${files}`;
      if (currentLength + row.length + 1 > MAX_PROMPT_CHARS) {
        truncated = true;
        break;
      }
      lines.push(row);
      currentLength += row.length + 1;
    }
    if (truncated) break;
  }

  if (totalTerms === 0) return '';
  if (truncated) {
    lines.push('… (additional terms omitted; read .wivyn/feature-map.json for the complete map)');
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
  for (const screen of document.screens) {
    if (!screen.screenshot) continue;
    const resolvedPath = await resolveScreenshot(root, screen.screenshot);
    if (resolvedPath) resolvedScreenshots[screen.id] = resolvedPath;
  }

  return FeatureMapResultSchema.parse({
    cwd,
    exists: true,
    path: mapPath,
    document,
    ...(Object.keys(resolvedScreenshots).length > 0 ? { resolvedScreenshots } : {}),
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
  return FeatureMapSummarySchema.parse({
    cwd,
    exists: true,
    screenCount: result.document.screens.length,
    termCount,
    ...(result.document.updatedAt ? { updatedAt: result.document.updatedAt } : {}),
  });
}

/**
 * Feature Map: loads project-local `.wivyn/feature-map.json` UI vocabularies for the native macOS
 * viewer and automatically injects a concise terminology index into conversation prompts.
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
    description: 'Project-local UI terminology maps (.wivyn/feature-map.json).',
    sections: [section('feature_map', async ({ env }) => {
      if (!env?.cwd) return '';
      const result = await loadFeatureMap(env.cwd);
      if (!result.document) return '';
      return formatFeatureMapPromptSection(result.document);
    })],
    methods: serve(featureMap, {
      load: async ({ cwd }) => load(cwd),
      list: async ({ cwds }) => list(cwds),
    }),
    api: { load, list } satisfies FeatureMapApi,
  };
});
