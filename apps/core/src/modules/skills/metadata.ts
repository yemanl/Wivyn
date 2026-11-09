import { ModuleError } from '@wivyn/protocol';

/** Agent Skills names: a conservative ASCII subset; the directory name and the metadata name must match. */
export const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HEADER_BYTES = 8192;

export class SkillMetadataError extends ModuleError {
  constructor(override readonly code: 'invalid_metadata' | 'unsupported_metadata') { super(code); }
}
function fail(code: SkillMetadataError['code']): never { throw new SkillMetadataError(code); }

function parseScalar(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || /[\t\x00-\x1f\x7f]/.test(trimmed)) return fail('invalid_metadata');
  if (trimmed.startsWith('"')) {
    if (!trimmed.endsWith('"') || trimmed.length < 2) return fail('invalid_metadata');
    try {
      const value: unknown = JSON.parse(trimmed);
      if (typeof value === 'string') return value;
    } catch {
      return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
    return fail('invalid_metadata');
  }
  if (trimmed.startsWith("'")) {
    if (!trimmed.endsWith("'") || trimmed.length < 2) return fail('invalid_metadata');
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  // Control characters check
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return fail('invalid_metadata');
  return trimmed;
}

/**
 * Standard Agent Skills frontmatter parser.
 * Extracts `name`, `description` and optional `origin`, while safely allowing standard extension
 * fields (such as `version`, `allowed-tools`, `license`, `author`) and nested/list blocks.
 */
export function parseMetadata(header: string) {
  if (Buffer.byteLength(header) > HEADER_BYTES || !header.startsWith('---\n') || !header.endsWith('\n---\n')) {
    return fail('invalid_metadata');
  }
  const lines = header.slice(4, -5).split('\n');
  const fields: Record<string, string> = Object.create(null) as Record<string, string>;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim() || line.startsWith('#')) continue;

    // Top-level key: e.g. name:, description:, allowed-tools:
    const keyMatch = /^([a-zA-Z0-9_-]+):(?:\s*(.*))?$/.exec(line);
    if (!keyMatch) {
      // Indented continuation from an unhandled block or malformed line
      if (/^\s+/.test(line)) continue;
      return fail('invalid_metadata');
    }

    const key = keyMatch[1]!.toLowerCase();
    const rawValue = keyMatch[2] ?? '';
    const hasIndented = i + 1 < lines.length && /^\s+/.test(lines[i + 1]!);

    if (/^[>|]-?$/.test(rawValue.trim())) {
      // Multi-line block scalar
      const block: string[] = [];
      while (i + 1 < lines.length && lines[i + 1]!.startsWith('  ')) {
        const next = lines[++i]!;
        if (!next.trim() || next.startsWith('   ') || next.includes('\t')) return fail('invalid_metadata');
        block.push(next.slice(2));
      }
      if (!block.length) return fail('invalid_metadata');
      fields[key] = block.join(rawValue.trim().startsWith('>') ? ' ' : '\n') + (rawValue.trim().endsWith('-') ? '' : '\n');
    } else if (hasIndented && !rawValue.trim()) {
      // Indented list or nested mapping under this key (e.g. allowed-tools: or metadata:)
      while (i + 1 < lines.length && /^\s+/.test(lines[i + 1]!)) {
        i++;
      }
    } else if (rawValue.trim()) {
      if (Object.hasOwn(fields, key)) return fail('invalid_metadata');
      fields[key] = parseScalar(rawValue);
    }
  }

  const { name, description, compatibility, origin } = fields;
  if (!name || name.length > 64 || !SKILL_NAME.test(name)) return fail('invalid_metadata');
  if (!description?.trim() || [...description].length > 2048 || description.length > 2048) return fail('invalid_metadata');
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(Object.values(fields).join(''))) return fail('invalid_metadata');
  if (compatibility !== undefined && (!compatibility.trim() || compatibility.length > 500)) return fail('invalid_metadata');
  if (origin !== undefined && (origin.length > 64 || !SKILL_NAME.test(origin))) return fail('invalid_metadata');

  return { name, description, ...origin === undefined ? {} : { origin } };
}
