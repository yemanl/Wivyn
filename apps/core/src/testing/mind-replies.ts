import type { ModelInput } from '@wivyn/protocol';
import { promptConstants } from '../modules/pulse/prompts.js';

/** Valid empty replies for known side completions; an unknown prompt is still an unexpected request. */
export function emptyMindReply(system: unknown): string | undefined {
  if (system === promptConstants.introspection)
    return JSON.stringify({
      scene: 'A synthetic discussion.',
      appraisal: null,
      ownerState: null,
      episodes: [],
      facts: [],
      stances: [],
      expectations: [],
      settled: [],
      concerns: [],
      curiosities: [],
      used: [],
    });
  if (system === promptConstants.consolidation) return JSON.stringify({ reflections: [] });
  if (system === promptConstants.review)
    return JSON.stringify({
      verdicts: [],
      dispositions: [],
      autobiography: [],
      relationshipEvents: [],
      beliefs: [],
      narrative: '',
      relationshipSummary: '',
      summaryEpisodes: [],
    });
  if (system === promptConstants.waking)
    return JSON.stringify({ concerns: [], curiosity: null, presence: null });
  return undefined;
}

/** Keep a strict foreground script separate from automatic pulse requests, with the real pulse installed. */
export function offlineModelsWithMind(port: number): ModelInput {
  return {
    gateway: {
      name: 'Fixture',
      api: 'openai-completions',
      apiKey: 'offline-test-key',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      models: ['offline', 'mind'].map(id => ({
        id,
        contextWindow: 32768,
        maxTokens: 4096,
        reasoning: false,
        images: false,
      })),
    },
    defaultModel: 'offline',
    slots: { mind: 'mind' },
    compaction: { enabled: true, thresholdPercent: 85 },
  };
}
