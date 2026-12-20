import { dirname, relative, resolve } from 'node:path';
import { examples } from './reference.js';

// Repository Markdown uses ATX headings, fenced examples and inline link destinations.
function prose(text: string) {
  return text
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[ \t]*$/gm, '')
    .replace(/`[^`\n]+`/g, value => value.slice(1, -1).replaceAll('](', '] ('));
}

function headings(body: string) {
  const ids = new Set<string>();
  for (const [, text] of body.matchAll(/^#{1,6}\s+(.+)$/gm)) {
    const base = text!
      .trim()
      .toLowerCase()
      .replace(/[^\p{Letter}\p{Number}_ -]/gu, '')
      .replaceAll(' ', '-');
    let slug = base;
    for (let i = 1; ids.has(slug); i++) slug = base + '-' + i;
    ids.add(slug);
  }
  return ids;
}

export function checkExamples(text: string) {
  const errors: string[] = [];
  for (const [name, schema] of Object.entries(examples)) {
    const section = text.split(/^### /m).find(part => part.startsWith(name + '\n'));
    const blocks = [...(section ?? '').matchAll(/^```json\n([\s\S]*?)^```$/gm)];
    if (!blocks.length) errors.push('Missing JSON example for ' + name);
    for (const match of blocks) {
      try {
        const parsed = schema.safeParse(JSON.parse(match[1]!));
        if (!parsed.success)
          errors.push(
            name + ' example: ' + parsed.error.issues.map(i => i.path.join('.') + ' ' + i.message).join(', '),
          );
      } catch {
        errors.push('Malformed JSON example for ' + name);
      }
    }
  }
  return errors;
}

export function audit(files: Map<string, string>, exists: (path: string) => boolean) {
  const errors: string[] = [];
  const warnings: string[] = [];
  const incoming = new Set<string>();
  const seen = new Map<string, string>();
  const anchors = new Map<string, Set<string>>();
  for (const [path, body] of files) anchors.set(path, headings(prose(body)));
  let links = 0;
  for (const [path, body] of files) {
    if (!body.endsWith('\n')) errors.push('Missing final newline in ' + path);
    if (path === 'docs/guides/configuration.md') errors.push(...checkExamples(body));
    const content = prose(body);
    for (const [, target] of content.matchAll(/\[[^\]\n]*\]\(([^)\n]+)\)/g)) {
      if (!target || /^(https?:|mailto:|data:)/.test(target)) continue;
      links++;
      try {
        const [file, hash] = target.split('#');
        const base = decodeURIComponent(file!.split('?')[0]!);
        const local = base ? relative('.', resolve(dirname(path), base)) : path;
        if (local === '..' || local.startsWith('../') || (!files.has(local) && !exists(local || '.'))) {
          errors.push(path + ' → invalid path ' + target);
          continue;
        }
        if (local !== path) incoming.add(local);
        if (hash && local.endsWith('.md') && !anchors.get(local)?.has(decodeURIComponent(hash))) {
          errors.push(path + ' → missing heading ' + target);
        }
      } catch {
        errors.push(path + ' → bad URL encoding ' + target);
      }
    }
    if (
      path.startsWith('docs/DECISIONS/') ||
      path.startsWith('docs/reference/') ||
      path.includes('/results/')
    )
      continue;
    const paragraphs = content
      .split(/\n\s*\n|\n(?=- |\d+\. )/)
      .filter(p => !p.startsWith('|'))
      .map(p => p.replace(/\s+/g, ' ').trim());
    if (content.length > 12000 || paragraphs.some(p => p.length > 1000))
      warnings.push('Review length: ' + path);
    for (const p of paragraphs.filter(p => p.length > 220)) {
      const previous = seen.get(p);
      if (previous) warnings.push('Repeated paragraph in ' + path + ' and ' + previous);
      seen.set(p, path);
    }
  }
  for (const path of files.keys()) {
    if (path.startsWith('docs/') && !incoming.has(path)) warnings.push('No inbound link: ' + path);
  }
  return { errors, warnings, links };
}
