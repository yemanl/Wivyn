export const MAX_RAW_CHARS = 500_000;
export const MAX_TEXT_CHARS = 40_000;
export const MAX_SNIPPET_CHARS = 1_000;

const HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function decodeEntities(input: string): string {
  return input.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos|nbsp);/gi, (raw, entity: string) => {
    if (entity.startsWith('#')) {
      const code =
        entity[1]?.toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
      const printable =
        code >= 32 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) && code !== 127;
      return printable ? String.fromCodePoint(code) : ' ';
    }
    return HTML_ENTITIES[entity.toLowerCase()] ?? raw;
  });
}

function extractMetaDescription(html: string): string {
  const tags = html.match(/<meta\b[^>]*>/gi) ?? [];
  let fallback = '';
  for (const tag of tags) {
    const nameMatch = /\b(?:name|property)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    const key = (nameMatch?.[1] ?? nameMatch?.[2] ?? nameMatch?.[3] ?? '').trim().toLowerCase();
    if (key !== 'description' && key !== 'og:description') continue;

    const contentMatch = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    const value = decodeEntities(contentMatch?.[1] ?? contentMatch?.[2] ?? contentMatch?.[3] ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 400);
    if (!value) continue;
    if (key === 'description') return value;
    if (!fallback) fallback = value;
  }
  return fallback;
}

function stripTagsToText(html: string): string {
  return decodeEntities(
    html
      .replace(
        /<\/?(?:p|div|section|article|main|header|footer|aside|nav|h[1-6]|li|tr|blockquote|pre|hr|br)\b[^>]*>/gi,
        '\n',
      )
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function extractHtml(html: string): {
  title: string;
  description: string;
  content: string;
  truncated: boolean;
} {
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = decodeEntities((titleMatch?.[1] ?? '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
  const description = extractMetaDescription(html);
  const withoutActive = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(title|script|style|template|noscript|iframe|object|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  const withoutChrome = withoutActive.replace(/<(nav|header|footer|aside)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  const cleaned = stripTagsToText(withoutChrome) || stripTagsToText(withoutActive);
  return {
    title,
    description,
    content: cleaned.slice(0, MAX_TEXT_CHARS),
    truncated: cleaned.length > MAX_TEXT_CHARS,
  };
}

export function isPrivateOrLocalHost(target: URL): boolean {
  const host = target.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    return true;
  }
  if (
    host === '::1' ||
    host === '0:0:0:0:0:0:0:1' ||
    host.startsWith('fe80:') ||
    host.startsWith('fc') ||
    host.startsWith('fd')
  ) {
    return true;
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!ipv4) return false;
  const a = Number(ipv4[1]);
  const b = Number(ipv4[2]);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}
