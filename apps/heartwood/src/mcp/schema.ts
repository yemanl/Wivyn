import { Ajv } from '@modelcontextprotocol/client/validators/ajv';
import { boundedJson, fail, LIMITS } from './policy.js';

// A deliberately finite JSON Schema subset: no refs, regex, formats, combinators or remote loading.
const allowed = new Set(['type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems', 'description', 'title']);
export function compileSchema(schema: unknown) {
  boundedJson(schema, LIMITS.schemaBytes);
  let nodes = 0;
  const walk = (value: unknown, depth: number) => {
    if (++nodes > 128 || depth > 8 || !value || typeof value !== 'object' || Array.isArray(value)) return fail('unsupported_schema');
    const s = value as Record<string, unknown>;
    if (Object.keys(s).some(key => !allowed.has(key)) || !['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'].includes(s.type as string)) return fail('unsupported_schema');
    if (s.type === 'object') {
      if (s.additionalProperties !== false || !s.properties || typeof s.properties !== 'object' || Array.isArray(s.properties)) return fail('unsupported_schema');
      for (const [key, child] of Object.entries(s.properties)) {
        if (['__proto__', 'constructor', 'prototype'].includes(key)) return fail('unsupported_schema');
        walk(child, depth + 1);
      }
    }
    if (s.type === 'array') walk(s.items, depth + 1);
  };
  walk(schema, 0);
  if ((schema as { type: string }).type !== 'object') return fail('unsupported_schema');
  try { return new Ajv({ strict: true, allErrors: false, coerceTypes: false, useDefaults: false, removeAdditional: false }).compile(schema as object); }
  catch { return fail('unsupported_schema'); }
}
