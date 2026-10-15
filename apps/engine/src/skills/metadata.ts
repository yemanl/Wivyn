import { SkillNameSchema } from '../../../../packages/contracts/src/skills.js';
import type { SkillErrorCode } from '../../../../packages/contracts/src/skills.js';

export const SKILL_LIMITS = { entries: 128, skills: 32, errors: 16, headerBytes: 8192, fileBytes: 16384, metadataBytes: 24000, outputBytes: 65536, milliseconds: 2000 } as const;
export class SkillError extends Error {
  constructor(readonly code: SkillErrorCode) { super(code); }
}
export function fail(code: SkillErrorCode): never { throw new SkillError(code); }
export function errorCode(error: unknown): SkillErrorCode { return error instanceof SkillError ? error.code : 'skill_unavailable'; }
export const safeName = (name: string) => SkillNameSchema.safeParse(name).success && !/(?:credential|secret|token|password|id-rsa|id-ed25519)/i.test(name);

function scalar(raw: string): string {
  if (!raw || /[\t\x00-\x1f\x7f]/.test(raw)) return fail('invalid_metadata');
  if (raw.startsWith('"')) {
    try { const value: unknown = JSON.parse(raw); if (typeof value === 'string') return value; } catch { /* fixed error below */ }
    return fail('invalid_metadata');
  }
  if (raw.startsWith("'")) {
    if (!/^'(?:[^']|'')*'$/.test(raw)) return fail('invalid_metadata');
    return raw.slice(1, -1).replace(/''/g, "'");
  }
  // Only unambiguous YAML string scalars; complex YAML is deliberately unsupported.
  if (/^[!&*\[\]{},#>|@`%"']|:(?:\s|$)|^[-?:](?:\s|$)|\s#/.test(raw) || /^(?:null|true|false|yes|no|on|off|~|[-+]?(?:\d.*|\.\d.*|\.inf|\.nan))$/i.test(raw)) return fail('invalid_metadata');
  return raw;
}

/** A conservative YAML subset, never an executable frontmatter interpreter. */
export function parseMetadata(header: string) {
  if (Buffer.byteLength(header) > SKILL_LIMITS.headerBytes || !header.startsWith('---\n') || !header.endsWith('\n---\n')) return fail('invalid_metadata');
  const lines = header.slice(4, -5).split('\n');
  const fields: Record<string, string> = Object.create(null) as Record<string, string>;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim() || line.startsWith('#')) continue;
    const match = /^([a-z][a-z-]*):(?: (.*))?$/.exec(line);
    if (!match) return fail('invalid_metadata');
    const key = match[1]!; const raw = match[2] ?? '';
    if (Object.hasOwn(fields, key)) return fail('invalid_metadata');
    if (!['name', 'description', 'license', 'compatibility'].includes(key)) return fail('unsupported_metadata');
    if (/^[>|]-?$/.test(raw)) {
      const block: string[] = [];
      while (i + 1 < lines.length && lines[i + 1]!.startsWith('  ')) {
        const next = lines[++i]!;
        if (!next.trim() || next.startsWith('   ') || next.includes('\t')) return fail('invalid_metadata');
        block.push(next.slice(2));
      }
      if (!block.length) return fail('invalid_metadata');
      fields[key] = block.join(raw.startsWith('>') ? ' ' : '\n') + (raw.endsWith('-') ? '' : '\n');
    } else fields[key] = scalar(raw);
  }
  const { name, description, compatibility } = fields;
  if (!name || !SkillNameSchema.safeParse(name).success || !description?.trim() || [...description].length > 1024 || description.length > 1024 ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(Object.values(fields).join('')) ||
    (compatibility !== undefined && (!compatibility.trim() || compatibility.length > 500))) return fail('invalid_metadata');
  return { name, description };
}
