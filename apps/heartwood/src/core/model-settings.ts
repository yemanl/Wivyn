import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ModelInputSchema, type ModelInput } from '@wivyn/accord';
import { providerFromEnvironment, type ProviderConfiguration } from '../provider.js';

export async function openModelSettings(home: string) {
  const path = join(home, 'config.json');
  let current: ModelInput | undefined;
  try { current = ModelInputSchema.parse(JSON.parse(await readFile(path, 'utf8'))); }
  catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw new Error('invalid_model_config'); }
  function provider(input = current) {
    return input ? providerFromEnvironment({ WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: input.baseUrl, WIVYN_MODEL_ID: input.modelId, WIVYN_MODEL_IDS: JSON.stringify(input.modelIds ?? []), WIVYN_MODEL_API_KEY: input.apiKey }) : undefined;
  }
  let queue = Promise.resolve();
  return {
    provider,
    status() { if (!current) return null; const { apiKey, ...value } = current; return { ...value, configured: Boolean(apiKey) }; },
    save(input: ModelInput): Promise<ProviderConfiguration> {
      const operation = queue.then(async () => {
      const parsed = ModelInputSchema.parse(input);
      const next = { ...parsed, ...(parsed.apiKey ? {} : current?.apiKey ? { apiKey: current.apiKey } : {}) };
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
