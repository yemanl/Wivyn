import { z } from 'zod';
import type { EmbeddingModel, ModelInput } from '@wivyn/protocol';
import { normalizedEndpoint } from './configuration.js';

/** Where and how to ask for vectors: resolved from the configuration, so the key never leaves the core. */
export type EmbeddingTarget = { url: string; apiKey: string; modelId: string; dimensions: number };

const ReplySchema = z.object({ data: z.array(z.object({ index: z.number().int().nonnegative(), embedding: z.array(z.number()) })) });

/**
 * The Embedding model's endpoint, or undefined when there is none to call: no `embedding` in the configuration, or its
 * provider is gone, disabled, has no key, or does not speak an OpenAI-compatible protocol.
 */
export function embeddingTarget(input: ModelInput | string, embedding: EmbeddingModel | undefined): EmbeddingTarget | undefined {
  if (typeof input === 'string' || !embedding) return undefined;
  const provider = input.providers.find(item => item.id === embedding.provider && item.enabled);
  const api = provider?.api ?? 'openai-completions';
  const apiKey = provider?.apiKey?.trim();
  if (!provider || !apiKey || (api !== 'openai-completions' && api !== 'openai-responses')) return undefined;
  return { url: `${normalizedEndpoint(provider.baseUrl, api)}/embeddings`, apiKey, modelId: embedding.modelId, dimensions: embedding.dimensions };
}

/**
 * One vector per text, in order. Redirects are refused so the key never follows one. A reply that is not one vector of
 * the configured length per text throws.
 */
export async function embed(target: EmbeddingTarget, texts: readonly string[], signal: AbortSignal): Promise<number[][]> {
  if (texts.length === 0) return [];
  const response = await fetch(target.url, {
    method: 'POST',
    redirect: 'error',
    signal,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${target.apiKey}` },
    body: JSON.stringify({ model: target.modelId, input: texts }),
  });
  if (!response.ok) throw new Error(`embedding request failed with status ${response.status}`);
  const { data } = ReplySchema.parse(await response.json());
  const vectors = [...data].sort((a, b) => a.index - b.index).map(item => item.embedding);
  if (vectors.length !== texts.length || vectors.some(vector => vector.length !== target.dimensions)) throw new Error('embedding reply does not match the request');
  return vectors;
}
