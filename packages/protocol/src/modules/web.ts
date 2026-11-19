import { z } from 'zod';
import { defineContract } from '../wire/contract.js';

export const WebProviderSchema = z.enum(['brave', 'tavily', 'exa', 'searxng']);
export type WebProvider = z.infer<typeof WebProviderSchema>;

export const WebBaseUrlSchema = z.url().max(2048).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && (url.protocol === 'https:' || url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
});

export const WebInputSchema = z.strictObject({
  provider: WebProviderSchema,
  apiKey: z.string().trim().min(1).max(4096).optional(),
  baseUrl: WebBaseUrlSchema.optional(),
}).superRefine((value, ctx) => {
  if (value.provider === 'searxng' && !value.baseUrl) {
    ctx.addIssue({ code: 'custom', message: 'SearXNG requires baseUrl' });
  }
});
export type WebInput = z.infer<typeof WebInputSchema>;

export const WebSettingsValueSchema = z.strictObject({
  provider: WebProviderSchema,
  configured: z.boolean(),
  source: z.enum(['file', 'environment', 'none']),
  baseUrl: WebBaseUrlSchema.optional(),
});
export type WebSettingsValue = z.infer<typeof WebSettingsValueSchema>;

/** Web search configuration (`~/.wivyn/web.json`); keys go in and are never returned. */
export const web = defineContract({
  name: 'web',
  methods: {
    settings: { input: z.strictObject({}), output: WebSettingsValueSchema },
    save: { input: WebInputSchema, output: WebSettingsValueSchema },
    clear: { input: z.strictObject({}), output: WebSettingsValueSchema },
  },
});
