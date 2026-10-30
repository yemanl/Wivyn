import { mkdir, readdir, readFile, writeFile, access } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { defineExtension, section, type Extension, type Registry } from '@earendil-works/pi-durable';
import type { SettingsValue } from '@wivyn/accord';

const manifestSchema = z.strictObject({ name: z.string().min(1).max(200), description: z.string().max(2000).default(''), entry: z.string().default('index.ts') });

export async function openVines(home: string, registry: Registry, changed: () => Promise<void>) {
  const root = join(home, 'extensions');
  await mkdir(root, { recursive: true, mode: 0o700 });
  const loaded = new Map<string, { digest: string; extension: Extension }>();
  let statuses: SettingsValue['vines'] = [];
  let closed = false;
  let ready = false;
  let queue = Promise.resolve();
  async function refresh() {
    const seen = new Set<string>();
    const next: SettingsValue['vines'] = [];
    let modified = false;
    for (const entry of (await readdir(root, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('.')) continue;
      if (!entry.isDirectory() && !/\.(ts|js|mjs)$/.test(entry.name)) continue;
      seen.add(entry.name);
      try {
        const directory = join(root, entry.name);
        let manifest = { name: entry.name, description: '', entry: 'index.ts' };
        if (entry.isDirectory()) {
          try { manifest = manifestSchema.parse(JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'))); }
          catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
        }
        if (entry.isDirectory() && manifest.entry === 'index.ts') { try { await access(join(directory, 'index.ts')); } catch { manifest.entry = 'index.js'; } }
        const path = entry.isDirectory() ? resolve(directory, manifest.entry) : directory;
        const source = await readFile(path, 'utf8');
        const digest = createHash('sha256').update(source).update(JSON.stringify(manifest)).digest('hex');
        if (loaded.get(entry.name)?.digest !== digest) {
          const stripped = path.endsWith('.ts') ? stripTypeScriptTypes(source) : source;
          const code = stripped.replace(/((?:from\s*|import\s*\(|import\s*)['"])([^'"]+)(['"])/g, (_match, prefix: string, target: string, suffix: string) => {
            const url = target.startsWith('.') ? pathToFileURL(resolve(dirname(path), target)).href : import.meta.resolve(target);
            return `${prefix}${url}${suffix}`;
          });
          const module: { default?: Extension | (() => Extension | Promise<Extension>) } = await import(`data:text/javascript;base64,${Buffer.from(`${code}\n//# sourceURL=${path}?${digest}`).toString('base64')}`);
          const extension = typeof module.default === 'function' ? await module.default() : module.default;
          if (!extension || typeof extension.name !== 'string' || !extension.name || extension.name.startsWith('wivyn.')) throw new Error('invalid_extension');
          const previous = loaded.get(entry.name);
          if ([...loaded.entries()].some(([key, value]) => key !== entry.name && value.extension.name === extension.name)) throw new Error('duplicate_extension');
          registry.install(extension);
          if (previous && previous.extension.name !== extension.name) registry.uninstall(previous.extension);
          loaded.set(entry.name, { digest, extension });
          modified = true;
        }
        next.push({ name: manifest.name, description: manifest.description, status: 'loaded' });
      } catch { next.push({ name: entry.name, description: '', status: 'failed', error: '扩展加载失败，请检查入口与导出。' }); }
    }
    for (const [name, value] of loaded) if (!seen.has(name)) { registry.uninstall(value.extension); loaded.delete(name); modified = true; }
    statuses = next;
    if (modified && ready) await changed();
  }
  function sync() { const operation = queue.then(() => closed ? undefined : refresh()); queue = operation.catch(() => {}); return operation; }
  await sync();
  ready = true;
  const timer = setInterval(() => { void sync().catch(() => {}); }, 750);
  timer.unref();
  return { sync, list: () => statuses, extensions: () => [...loaded.values()].map(value => value.extension), async close() { closed = true; clearInterval(timer); await queue; } };
}

const PELE_MANIFEST = "{\n  \"name\": \"Pele\",\n  \"description\": \"Mermaid 图表绘图指导与 diagram_check 语法预检\",\n  \"entry\": \"index.ts\"\n}\n";
const PELE_VINE = "import { Type } from '@earendil-works/pi-ai';\nimport { defineExtension, defineTool, section } from '@earendil-works/pi-durable';\nimport { detectType, parse, PeleError } from 'pele';\n\nconst LIMITS = { limit: 50_000, maxEdges: 5_000 };\n\nconst guidance = `Replies can include \\`\\`\\`mermaid code blocks; Pergola renders them inline as themed SVG diagrams with Pele.\nUse a diagram when structure, flow, state transitions, sequences or entity relationships are clearer visually than in prose.\nPrefer standard Mermaid types (flowchart, sequenceDiagram, stateDiagram-v2, classDiagram, erDiagram, gantt, mindmap, timeline, kanban, architecture-beta).\nKeep labels concise, avoid raw HTML tags or external images, and call diagram_check before sending complex diagrams so syntax errors are fixed first.`;\n\nexport default defineExtension({\n  name: 'pele',\n  sections: [section('pele', () => guidance)],\n  tools: [\n    defineTool({\n      name: 'diagram_check',\n      description: 'Validate Mermaid diagram syntax with Pele before including it in a reply or file.',\n      parameters: Type.Object({ source: Type.String() }),\n      replay: 'safe',\n      async execute({ source }) {\n        try {\n          const parsed = parse(source, LIMITS);\n          return {\n            output: [{\n              type: 'text',\n              text: JSON.stringify({ ok: true, type: detectType(source) ?? parsed.type, mermaidType: parsed.mermaidType }),\n            }],\n          };\n        } catch (error) {\n          if (error instanceof PeleError) {\n            return {\n              isError: true,\n              output: [{\n                type: 'text',\n                text: JSON.stringify({\n                  ok: false,\n                  code: error.code,\n                  type: error.type,\n                  mermaidType: error.mermaidType,\n                  line: error.line,\n                  column: error.column,\n                  snippet: error.snippet,\n                  message: error.message,\n                }),\n              }],\n            };\n          }\n          throw error;\n        }\n      },\n    }),\n  ],\n});\n";

async function writeOnce(path: string, content: string) {
  await writeFile(path, content, { flag: 'wx' }).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  });
}

/** Seed the default Pele Vine in `~/.wivyn/extensions/pele/` without overwriting owner edits. */
export async function seedDefaultVines(home: string) {
  const dir = join(home, 'extensions', 'pele');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await Promise.all([
    writeOnce(join(dir, 'manifest.json'), PELE_MANIFEST),
    writeOnce(join(dir, 'index.ts'), PELE_VINE),
  ]);
}

export function vineAuthoring(home: string) {
  return defineExtension({ name: 'wivyn.vines.authoring', sections: [section('vines', () => `Vines are Pi Durable extensions in ${home}/extensions. Write a .ts/.js file, or a directory with index.ts and optional manifest.json {"name":"example","description":"...","entry":"index.ts"}. Export default a Pi Durable Extension or a factory returning one. Import defineExtension, defineTool, section and hook from '@earendil-works/pi-durable', and Type from '@earendil-works/pi-ai'. Use a unique extension name outside the reserved wivyn.* namespace. File changes hot-replace that extension through registry.install; deletion uninstalls it. Existing work finishes on its captured registry; future requests use the replacement. Skills are plain instructions; Vines add executable tools and hooks. Use the computer tools to author and fix both.`, { tag: false })] });
}
