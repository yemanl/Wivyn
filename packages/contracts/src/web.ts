import { z } from 'zod';

export const WEB_LIMITS = { results: 5, url: 2048, query: 300, title: 240, snippet: 1000,
  text: 16_000, bodyBytes: 262_144, outputBytes: 100_000, redirects: 3, milliseconds: 8_000, concurrent: 4 } as const;
const clean = (max: number) => z.string().max(max).refine(s => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(s));
export const WebUrlSchema = clean(WEB_LIMITS.url).min(1).refine(value => {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.hash && url.href === value;
  } catch { return false; }
});
export const WebSearchArgsSchema = z.strictObject({ query: clean(WEB_LIMITS.query).trim().min(1), limit: z.number().int().min(1).max(WEB_LIMITS.results).optional() });
export const WebFetchArgsSchema = z.strictObject({ url: clean(WEB_LIMITS.url).min(1) });
export const WebSourceSchema = z.strictObject({ citation: z.string().regex(/^S[1-5]$/), url: WebUrlSchema,
  title: clean(WEB_LIMITS.title), snippet: clean(WEB_LIMITS.snippet), retrievedAt: z.iso.datetime(), truncated: z.boolean() });
export const WebSearchResultSchema = z.strictObject({ untrusted: z.literal(true), provider: clean(80).min(1),
  sources: z.array(WebSourceSchema).max(WEB_LIMITS.results), truncated: z.boolean() });
export const WebFetchResultSchema = z.strictObject({ untrusted: z.literal(true), source: WebSourceSchema,
  fetchedUrl: WebUrlSchema, mediaType: z.enum(['text/html', 'text/plain']), text: clean(WEB_LIMITS.text), truncated: z.boolean() });
export const WebErrorCodeSchema = z.enum(['invalid_request', 'disabled', 'provider_unavailable', 'provider_error',
  'url_denied', 'dns_denied', 'peer_denied', 'unsupported_media', 'limit_exceeded', 'timeout', 'cancelled', 'busy', 'fetch_unavailable']);
export const WebErrorSchema = z.strictObject({ untrusted: z.literal(true), error: WebErrorCodeSchema });
export type WebSearchArgs = z.infer<typeof WebSearchArgsSchema>;
export type WebFetchArgs = z.infer<typeof WebFetchArgsSchema>;
export type WebSource = z.infer<typeof WebSourceSchema>;
export type WebSearchResult = z.infer<typeof WebSearchResultSchema>;
export type WebFetchResult = z.infer<typeof WebFetchResultSchema>;
export type WebErrorCode = z.infer<typeof WebErrorCodeSchema>;
