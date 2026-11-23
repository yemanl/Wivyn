import type { MindValue } from '../runtime/mind.js';

export function nodeRow(id: string, values: Record<string, MindValue> = {}) {
  return {
    id,
    kind: 'episode',
    title: 'Coffee scene',
    content: 'I tried 咖啡 after testing.',
    when_to_recall: 'coffee 咖啡',
    source: 'observed',
    confidence: 1,
    valence: 0,
    arousal: 0,
    salience: 0.5,
    scope: null,
    status: 'active',
    superseded_by: null,
    rewound: 0,
    valid_from: 1000,
    valid_until: null,
    created_at: 1000,
    expired_at: null,
    access_count: 0,
    recent_access: '[]',
    generation: 0,
    ...values,
  };
}
