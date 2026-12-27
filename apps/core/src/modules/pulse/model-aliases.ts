import { randomUUID } from 'node:crypto';

const singleIds = new Set([
  'id',
  'requestId',
  'conversationId',
  'candidate',
  'target',
  'stance',
  'to',
  'src',
  'dst',
  'supersededBy',
  'superseded_by',
  'node_id',
  'conversation_id',
  'request_id',
  'origin_conversation',
  'origin_request',
  'settledRequest',
  'settled_request',
  'settled_conversation',
  'curiosity',
  'factId',
  'legacyNodeId',
]);
const idLists = new Set([
  'support',
  'counter',
  'basis',
  'episodes',
  'episode',
  'related',
  'used',
  'supportingEpisodes',
  'opposingEpisodes',
  'summaryBasisEpisodes',
  'summaryEpisodes',
  'sourceFactIds',
]);

// Only identifier fields are projected; quotes and natural-language bodies must remain exact evidence.
function project(value: unknown, key: string, translate: (id: string) => string): unknown {
  if (typeof value === 'string') {
    if (singleIds.has(key)) return translate(value);
    if (idLists.has(key)) {
      try {
        const parsed: unknown = JSON.parse(value);
        if (Array.isArray(parsed))
          return JSON.stringify(parsed.map(id => (typeof id === 'string' ? translate(id) : id)));
      } catch {}
      return translate(value);
    }
    return value;
  }
  if (Array.isArray(value)) return value.map(item => project(item, key, translate));
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([field, item]) => [field, project(item, field, translate)]),
    );
  return value;
}

export function modelAliases(input: string) {
  const forward = new Map<string, string>(),
    reverse = new Map<string, string>(),
    unknown = new Map<string, string>();
  const translated = project(JSON.parse(input), '', id => {
    let alias = forward.get(id);
    if (!alias) {
      alias = `i${forward.size + 1}`;
      forward.set(id, alias);
      reverse.set(alias, id);
    }
    return alias;
  });
  return {
    input: JSON.stringify(translated),
    encode(output: unknown): string {
      return JSON.stringify(project(output, '', id => forward.get(id) ?? id));
    },
    restore(output: string): string {
      let parsed: unknown;
      try {
        parsed = JSON.parse(output);
      } catch {
        return output;
      }
      return JSON.stringify(
        project(parsed, '', id => {
          const original = reverse.get(id);
          if (original) return original;
          // Unknown call-local references remain unknown to validators, without leaking aliases into the journal.
          if (/^i\d+$/.test(id)) {
            if (!unknown.has(id)) unknown.set(id, randomUUID());
            return unknown.get(id)!;
          }
          return id;
        }),
      );
    },
  };
}
