import { MAX_SNIPPET_CHARS } from './html.js';

/** Upstream Exa `/contents` character request limit (distinct from local recoverable truncation). */
export const MAX_EXA_UPSTREAM_CHARS = 500_000;

export type WebConfig =
  | { provider: 'brave'; apiKey: string; baseUrl?: string }
  | { provider: 'tavily'; apiKey: string; baseUrl?: string }
  | { provider: 'exa'; apiKey: string; baseUrl?: string }
  | { provider: 'searxng'; baseUrl: string };

export type ProviderFetchResult = {
  url: string;
  title: string;
  contentType: string;
  content: string;
  truncated: boolean;
  upstreamTruncated?: boolean | undefined;
  upstreamTruncationReason?: 'confirmed' | 'suspected' | undefined;
  upstreamLimitChars?: number | undefined;
  provider: 'exa' | 'tavily';
};

export type SearchResultItem = {
  title: string;
  url: string;
  snippet: string;
};

function providerFetchEndpoint(
  baseUrl: string | undefined,
  defaultUrl: string,
  endpointName: 'contents' | 'extract',
): string {
  if (!baseUrl) return defaultUrl;
  const url = new URL(baseUrl);
  if (/\/search\/?$/i.test(url.pathname)) {
    url.pathname = url.pathname.replace(/\/search\/?$/i, `/${endpointName}`);
    return url.href;
  }
  return new URL(endpointName, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`).href;
}

export async function fetchViaProvider(
  config: WebConfig,
  target: URL,
  signal: AbortSignal,
): Promise<ProviderFetchResult | null> {
  if (config.provider === 'exa') {
    const endpoint = providerFetchEndpoint(config.baseUrl, 'https://api.exa.ai/contents', 'contents');
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': config.apiKey },
      body: JSON.stringify({ urls: [target.href], text: { maxCharacters: MAX_EXA_UPSTREAM_CHARS } }),
      signal,
    });
    if (!response.ok) return null;
    const body = (await response.json()) as {
      results?: {
        title?: string;
        url?: string;
        text?: string;
        truncated?: boolean;
        textTruncated?: boolean;
      }[];
    };
    const item = (body.results ?? []).find(r => typeof r.text === 'string' && r.text.trim().length > 0);
    if (!item?.text) return null;
    // Measure raw returned string BEFORE trimming so trailing whitespace never masks upstream truncation.
    const rawText = item.text;
    const text = rawText.trim();
    const confirmedTruncated = item.truncated === true || item.textTruncated === true;
    const suspectedTruncated = !confirmedTruncated && rawText.length >= MAX_EXA_UPSTREAM_CHARS;
    const upstreamTruncated = confirmedTruncated || suspectedTruncated;
    const upstreamTruncationReason: 'confirmed' | 'suspected' | undefined = confirmedTruncated
      ? 'confirmed'
      : suspectedTruncated
        ? 'suspected'
        : undefined;
    return {
      url: (item.url ?? target.href).trim() || target.href,
      title: (item.title ?? '').trim().slice(0, 240),
      contentType: 'text/markdown',
      content: text,
      truncated: upstreamTruncated,
      ...(upstreamTruncated
        ? {
            upstreamTruncated: true,
            upstreamTruncationReason,
            upstreamLimitChars: MAX_EXA_UPSTREAM_CHARS,
          }
        : {}),
      provider: 'exa',
    };
  }

  if (config.provider === 'tavily') {
    const endpoint = providerFetchEndpoint(config.baseUrl, 'https://api.tavily.com/extract', 'extract');
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify({ urls: [target.href], format: 'markdown' }),
      signal,
    });
    if (!response.ok) return null;
    const body = (await response.json()) as {
      results?: { url?: string; title?: string; raw_content?: string; truncated?: boolean }[];
    };
    const item = (body.results ?? []).find(
      r => typeof r.raw_content === 'string' && r.raw_content.trim().length > 0,
    );
    if (!item?.raw_content) return null;
    const text = item.raw_content.trim();
    const confirmedTruncated = item.truncated === true;
    return {
      url: (item.url ?? target.href).trim() || target.href,
      title: (item.title ?? '').trim().slice(0, 240),
      contentType: 'text/markdown',
      content: text,
      truncated: confirmedTruncated,
      ...(confirmedTruncated
        ? { upstreamTruncated: true, upstreamTruncationReason: 'confirmed' as const }
        : {}),
      provider: 'tavily',
    };
  }

  return null;
}

type RawSearchItem = {
  title?: string | undefined;
  url?: string | undefined;
  snippet?: string | undefined;
};

export async function searchWithProvider(
  config: WebConfig,
  query: string,
  limit: number,
  signal: AbortSignal,
): Promise<SearchResultItem[]> {
  let rawResults: RawSearchItem[] = [];

  if (config.provider === 'brave') {
    const endpoint = new URL(config.baseUrl ?? 'https://api.search.brave.com/res/v1/web/search');
    endpoint.searchParams.set('q', query);
    endpoint.searchParams.set('count', String(limit));
    const response = await fetch(endpoint, {
      headers: { Accept: 'application/json', 'X-Subscription-Token': config.apiKey },
      signal,
    });
    if (!response.ok) throw new Error(`Brave Search HTTP ${response.status}`);
    const body = (await response.json()) as {
      web?: { results?: { title?: string; url?: string; description?: string }[] };
    };
    rawResults = (body.web?.results ?? []).map(r => ({
      title: r.title,
      url: r.url,
      snippet: r.description,
    }));
  } else if (config.provider === 'tavily') {
    const response = await fetch(config.baseUrl ?? 'https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: config.apiKey, query, max_results: limit }),
      signal,
    });
    if (!response.ok) throw new Error(`Tavily Search HTTP ${response.status}`);
    const body = (await response.json()) as {
      results?: { title?: string; url?: string; content?: string }[];
    };
    rawResults = (body.results ?? []).map(r => ({
      title: r.title,
      url: r.url,
      snippet: r.content,
    }));
  } else if (config.provider === 'exa') {
    const response = await fetch(config.baseUrl ?? 'https://api.exa.ai/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': config.apiKey },
      body: JSON.stringify({
        query,
        numResults: limit,
        contents: { text: { maxCharacters: MAX_SNIPPET_CHARS } },
      }),
      signal,
    });
    if (!response.ok) throw new Error(`Exa Search HTTP ${response.status}`);
    const body = (await response.json()) as {
      results?: { title?: string; url?: string; text?: string }[];
    };
    rawResults = (body.results ?? []).map(r => ({ title: r.title, url: r.url, snippet: r.text }));
  } else {
    const endpoint = new URL(
      'search',
      config.baseUrl.endsWith('/') ? config.baseUrl : `${config.baseUrl}/`,
    );
    endpoint.searchParams.set('q', query);
    endpoint.searchParams.set('format', 'json');
    const response = await fetch(endpoint, { headers: { Accept: 'application/json' }, signal });
    if (!response.ok) throw new Error(`SearXNG HTTP ${response.status}`);
    const body = (await response.json()) as {
      results?: { title?: string; url?: string; content?: string }[];
    };
    rawResults = (body.results ?? []).map(r => ({
      title: r.title,
      url: r.url,
      snippet: r.content,
    }));
  }

  return rawResults.slice(0, limit).map(r => ({
    title: (r.title ?? '').trim().slice(0, 240),
    url: (r.url ?? '').trim(),
    snippet: (r.snippet ?? '').trim().slice(0, MAX_SNIPPET_CHARS),
  }));
}
