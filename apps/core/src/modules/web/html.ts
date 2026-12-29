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

const SKIP_ACTIVE_TAGS = new Set([
  'title',
  'script',
  'style',
  'template',
  'noscript',
  'iframe',
  'object',
  'svg',
]);

const CHROME_TAGS = new Set(['nav', 'header', 'footer', 'aside']);

const BLOCK_TAGS = new Set([
  'p',
  'div',
  'section',
  'article',
  'main',
  'header',
  'footer',
  'aside',
  'nav',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'li',
  'tr',
  'blockquote',
  'pre',
  'hr',
  'br',
]);

const ASYNC_YIELD_STEP_CHARS = 256 * 1024;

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

function normalizeText(raw: string): string {
  return decodeEntities(raw)
    .replace(/[ \t\r]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function isTagNameStart(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isTagNameChar(code: number): boolean {
  return (
    isTagNameStart(code) ||
    (code >= 48 && code <= 57) ||
    code === 45 || // -
    code === 58 || // :
    code === 95 // _
  );
}

function isTagBoundaryChar(code: number | undefined): boolean {
  return (
    code === undefined ||
    code === 62 || // >
    code === 47 || // /
    code === 32 ||
    code === 9 ||
    code === 10 ||
    code === 13 ||
    code === 12
  );
}

function findTagEnd(html: string, start: number): { end: number; closed: boolean } {
  const n = html.length;
  let quote = 0;
  for (let i = start; i < n; i++) {
    const ch = html.charCodeAt(i);
    if (quote !== 0) {
      if (ch === quote) quote = 0;
      continue;
    }
    if (ch === 34 || ch === 39) {
      quote = ch;
    } else if (ch === 62) {
      return { end: i, closed: true };
    } else if (ch === 60) {
      // Unclosed tag interrupted by another `<` — stop linearly without backtracking.
      return { end: i - 1, closed: false };
    }
  }
  return { end: n - 1, closed: false };
}

function findClosingTag(lower: string, tagName: string, from: number): { start: number; end: number } | null {
  const needle = `</${tagName}`;
  const n = lower.length;
  let pos = from;
  while (pos < n) {
    const idx = lower.indexOf(needle, pos);
    if (idx === -1) return null;
    const afterName = idx + needle.length;
    if (isTagBoundaryChar(lower.charCodeAt(afterName))) {
      const gt = lower.indexOf('>', afterName);
      return { start: idx, end: gt === -1 ? n - 1 : gt };
    }
    pos = afterName;
  }
  return null;
}

function parseMetaTag(tag: string): { key: 'description' | 'og:description'; value: string } | null {
  if (tag.length > 4_096) return null;
  const nameMatch = /\b(?:name|property)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
  const key = (nameMatch?.[1] ?? nameMatch?.[2] ?? nameMatch?.[3] ?? '').trim().toLowerCase();
  if (key !== 'description' && key !== 'og:description') return null;
  const contentMatch = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
  const value = decodeEntities(contentMatch?.[1] ?? contentMatch?.[2] ?? contentMatch?.[3] ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 400);
  if (!value) return null;
  return { key, value };
}

function stripInlineTagsLinear(text: string): string {
  const parts: string[] = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const lt = text.indexOf('<', i);
    if (lt === -1) {
      parts.push(text.slice(i));
      break;
    }
    if (lt > i) parts.push(text.slice(i, lt));
    const { end } = findTagEnd(text, lt + 1);
    parts.push(' ');
    i = end + 1;
  }
  return parts.join('');
}

type HtmlScanState = {
  readonly html: string;
  readonly lower: string;
  readonly lastChromeClose: ReadonlyMap<string, number>;
  readonly mainBuf: string[];
  readonly fallbackBuf: string[];
  readonly chromeDepth: Map<string, number>;
  title: string;
  description: string;
  ogDescription: string;
  pos: number;
};

function createScanState(html: string): HtmlScanState {
  // HTML names are ASCII case-insensitive. Unicode folding can expand a
  // character (e.g. İ) and shift every later offset into the original HTML.
  const lower = html.replace(/[A-Z]+/g, name => name.toLowerCase());
  const lastChromeClose = new Map<string, number>();
  for (const tag of CHROME_TAGS) {
    lastChromeClose.set(tag, lower.lastIndexOf(`</${tag}`));
  }
  return {
    html,
    lower,
    lastChromeClose,
    mainBuf: [],
    fallbackBuf: [],
    chromeDepth: new Map(),
    title: '',
    description: '',
    ogDescription: '',
    pos: 0,
  };
}

function stepHtmlScan(state: HtmlScanState, stopAt: number): void {
  const { html, lower, lastChromeClose, mainBuf, fallbackBuf, chromeDepth } = state;
  const n = html.length;
  const limit = Math.min(n, stopAt);

  const emitText = (chunk: string) => {
    if (!chunk) return;
    fallbackBuf.push(chunk);
    if (chromeDepth.size === 0) mainBuf.push(chunk);
  };

  while (state.pos < limit) {
    const lt = html.indexOf('<', state.pos);
    if (lt === -1) {
      emitText(html.slice(state.pos));
      state.pos = n;
      break;
    }
    if (lt > state.pos) {
      emitText(html.slice(state.pos, lt));
    }
    state.pos = lt;
    if (lt >= limit) break;

    // HTML comment <!-- ... -->
    if (html.startsWith('<!--', lt)) {
      const endComment = html.indexOf('-->', lt + 4);
      emitText(' ');
      if (endComment === -1) {
        state.pos = n;
        break;
      }
      state.pos = endComment + 3;
      continue;
    }

    // Closing tag </tag>
    if (lt + 1 < n && html.charCodeAt(lt + 1) === 47) {
      let nameEnd = lt + 2;
      if (nameEnd < n && isTagNameStart(html.charCodeAt(nameEnd))) {
        while (nameEnd < n && isTagNameChar(html.charCodeAt(nameEnd))) nameEnd++;
        const tagName = lower.slice(lt + 2, nameEnd);
        const { end, closed } = findTagEnd(html, nameEnd);
        if (CHROME_TAGS.has(tagName)) {
          const depth = chromeDepth.get(tagName) ?? 0;
          if (depth > 1) chromeDepth.set(tagName, depth - 1);
          else chromeDepth.delete(tagName);
        }
        emitText(BLOCK_TAGS.has(tagName) ? '\n' : ' ');
        state.pos = closed ? end + 1 : end + 1;
        continue;
      }
      emitText('<');
      state.pos = lt + 1;
      continue;
    }

    // DOCTYPE or processing instruction <! ... > / <? ... >
    if (lt + 1 < n && (html.charCodeAt(lt + 1) === 33 || html.charCodeAt(lt + 1) === 63)) {
      const { end } = findTagEnd(html, lt + 2);
      emitText(' ');
      state.pos = end + 1;
      continue;
    }

    // Opening tag <tag ...>
    let nameEnd = lt + 1;
    if (nameEnd >= n || !isTagNameStart(html.charCodeAt(nameEnd))) {
      emitText('<');
      state.pos = lt + 1;
      continue;
    }
    while (nameEnd < n && isTagNameChar(html.charCodeAt(nameEnd))) nameEnd++;
    const tagName = lower.slice(lt + 1, nameEnd);
    if (!isTagBoundaryChar(html.charCodeAt(nameEnd))) {
      emitText('<');
      state.pos = lt + 1;
      continue;
    }

    const { end, closed } = findTagEnd(html, nameEnd);
    const selfClosing = closed && end > lt && html.charCodeAt(end - 1) === 47;

    if (tagName === 'meta' && !state.description && closed) {
      const meta = parseMetaTag(html.slice(lt, end + 1));
      if (meta) {
        if (meta.key === 'description') state.description = meta.value;
        else if (!state.ogDescription) state.ogDescription = meta.value;
      }
    }

    if (SKIP_ACTIVE_TAGS.has(tagName)) {
      if (selfClosing || !closed) {
        emitText(' ');
        state.pos = end + 1;
        continue;
      }
      const closing = findClosingTag(lower, tagName, end + 1);
      if (tagName === 'title' && !state.title) {
        const rawTitle = html.slice(end + 1, closing ? closing.start : Math.min(n, end + 1 + 2_048));
        state.title = decodeEntities(stripInlineTagsLinear(rawTitle))
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 240);
      }
      emitText(' ');
      if (!closing) {
        // Unclosed active tag (e.g. malformed <script>) consumes to EOF in O(1).
        state.pos = n;
        break;
      }
      state.pos = closing.end + 1;
      continue;
    }

    if (CHROME_TAGS.has(tagName) && !selfClosing && closed) {
      if ((lastChromeClose.get(tagName) ?? -1) > end) {
        chromeDepth.set(tagName, (chromeDepth.get(tagName) ?? 0) + 1);
      }
    }

    emitText(BLOCK_TAGS.has(tagName) ? '\n' : ' ');
    state.pos = end + 1;
  }
}

function finalizeScanState(state: HtmlScanState): {
  title: string;
  description: string;
  content: string;
  truncated: boolean;
} {
  const cleanedMain = normalizeText(state.mainBuf.join(''));
  const cleaned = cleanedMain || normalizeText(state.fallbackBuf.join(''));
  return {
    title: state.title,
    description: state.description || state.ogDescription,
    content: cleaned,
    truncated: false,
  };
}

/** Strictly linear-time O(N) HTML text extractor (immune to malformed/unclosed tag backtracking). */
export function extractHtml(html: string): {
  title: string;
  description: string;
  content: string;
  truncated: boolean;
} {
  const state = createScanState(html);
  stepHtmlScan(state, html.length);
  return finalizeScanState(state);
}

/**
 * Cooperative, abortable linear-time HTML extractor that yields periodically on large inputs
 * so oversized or malformed HTML never starves Core's event loop and respects abort/timeout signals.
 */
export async function extractHtmlAsync(
  html: string,
  signal?: AbortSignal,
): Promise<{
  title: string;
  description: string;
  content: string;
  truncated: boolean;
}> {
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error('HTML extraction aborted');
  }
  const state = createScanState(html);
  const n = html.length;
  while (state.pos < n) {
    if (signal?.aborted) {
      throw signal.reason instanceof Error ? signal.reason : new Error('HTML extraction aborted');
    }
    const nextStop = Math.min(n, state.pos + ASYNC_YIELD_STEP_CHARS);
    stepHtmlScan(state, nextStop);
    if (state.pos < n) {
      await new Promise<void>(resolve => setImmediate(resolve));
    }
  }
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error('HTML extraction aborted');
  }
  return finalizeScanState(state);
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
