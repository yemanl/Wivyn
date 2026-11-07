import { z } from 'zod';
import { ModelBaseUrlSchema } from './settings.js';

export const ModelProbeInputSchema = z.strictObject({
  provider: z.string().trim().min(1).max(100),
  baseUrl: ModelBaseUrlSchema,
  modelId: z.string().trim().max(200),
  apiKey: z.string().min(1).max(4096).optional(),
});
export type ModelProbeInput = z.infer<typeof ModelProbeInputSchema>;
export const ModelProbeCodeSchema = z.enum(['auth', 'model', 'url', 'network', 'timeout', 'unsupported', 'invalid_response', 'key_required', 'runtime_unavailable']);
export type ModelProbeCode = z.infer<typeof ModelProbeCodeSchema>;
