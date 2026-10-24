import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ModelInputSchema, ModelProbeInputSchema, type ModelInput } from '@wivyn/accord';
import { providerFromEnvironment, type ProviderConfiguration } from '../provider.js';

import { ModelProbeError, probeModel } from './model-probe.js';

export function normalizedModelEndpoint(value: string) { return new URL(value).href.replace(/\/+$/, ''); }

export async function openModelSettings(home: string, env: NodeJS.ProcessEnv = process.env) {
  const path = join(home, 'config.json');
  let current: ModelInput | undefined;
  try { current = ModelInputSchema.parse(JSON.parse(await readFile(path, 'utf8'))); }
  catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw new Error('invalid_model_config'); }
  const environment = env.WIVYN_MODEL_ENABLED === '1' ? ModelInputSchema.safeParse({ provider: 'openai-compatible', baseUrl: env.WIVYN_MODEL_BASE_URL, modelId: env.WIVYN_MODEL_ID, modelIds: (() => { try { return JSON.parse(env.WIVYN_MODEL_IDS ?? '[]'); } catch { return null; } })(), apiKey: env.WIVYN_MODEL_API_KEY?.trim() }).data : undefined;
  function effective() { return current ?? environment; }
  function credentials(input: ModelInput) {
    const previous = effective();
    const apiKey = input.apiKey || (previous && normalizedModelEndpoint(previous.baseUrl) === normalizedModelEndpoint(input.baseUrl) ? previous.apiKey : undefined);
    if (!apiKey) throw new ModelProbeError('key_required');
    return { ...input, apiKey };
  }
  function provider(input = current) {
    return input ? providerFromEnvironment({ WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: input.baseUrl, WIVYN_MODEL_ID: input.modelId, WIVYN_MODEL_IDS: JSON.stringify(input.modelIds ?? []), WIVYN_MODEL_API_KEY: input.apiKey }) : undefined;
  }
  let queue = Promise.resolve();
  return {
    provider,
    source(): 'file' | 'environment' | 'none' { return current ? 'file' : environment ? 'environment' : 'none'; },
    status() { const input = effective(); if (!input) return null; const { apiKey, ...value } = input; return { ...value, configured: Boolean(apiKey) }; },
    async probe(input: ModelInput, operation: 'model_discover' | 'model_test') {
      const parsed = (operation === 'model_discover' ? ModelProbeInputSchema : ModelInputSchema).safeParse(input);
      if (!parsed.success) throw new ModelProbeError('url');
      return probeModel(credentials(parsed.data), operation);
    },
    save(input: ModelInput): Promise<ProviderConfiguration> {
      const operation = queue.then(async () => {
      const parsed = ModelInputSchema.parse(input);
      const next = credentials(parsed);
      const configured = provider(next);
      if (!configured || configured.readiness !== 'ready') throw new Error('invalid_model_config');
      const temporary = `${path}.${randomUUID()}`;
      await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
      await rename(temporary, path);
      current = next;
      return configured;
      });
      queue = operation.then(() => {}, () => {});
      return operation;
    },
  };
}
