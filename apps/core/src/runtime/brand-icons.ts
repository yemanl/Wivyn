import { createHash } from 'node:crypto';
import { access, mkdir, stat } from 'node:fs/promises';
import { extname, join, relative, resolve } from 'node:path';
import { atomicWriteFile } from './atomic-file.js';

export type McpProtocolIcon = {
  readonly src: string;
  readonly mimeType?: string | undefined;
  readonly sizes?: readonly string[] | undefined;
  readonly theme?: 'light' | 'dark' | undefined;
};

const ICON_EXTENSIONS = new Set(['.png', '.svg', '.webp', '.jpg', '.jpeg', '.ico', '.icns']);
const STANDARD_ICON_PATHS = [
  'icon.png',
  'icon.svg',
  'icon.webp',
  'icon.jpg',
  'icon.jpeg',
  'logo.png',
  'logo.svg',
  '.claude-plugin/icon.png',
  '.claude-plugin/icon.svg',
  'assets/icon.png',
  'assets/icon.svg',
  'assets/logo.png',
  'assets/logo.svg',
];

const FETCH_TIMEOUT_MS = 4_000;
const MAX_ICON_BYTES = 512 * 1024;
const KNOWN_SECOND_LEVEL_TLDS = new Set([
  'co.uk',
  'org.uk',
  'com.cn',
  'net.cn',
  'org.cn',
  'co.jp',
  'com.au',
  'com.hk',
  'com.tw',
]);

async function fileExists(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    return info.isFile() && info.size > 0 && info.size <= MAX_ICON_BYTES;
  } catch {
    return false;
  }
}

function isInsideRoot(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate));
  return rel !== '' && !rel.startsWith('..') && !rel.includes('\0');
}

function extFromContentType(contentType: string, fallbackUrl: string): string | null {
  const ct = contentType.toLowerCase().split(';')[0]?.trim() ?? '';
  if (ct === 'image/png') return '.png';
  if (ct === 'image/webp') return '.webp';
  if (ct === 'image/jpeg' || ct === 'image/jpg') return '.jpg';
  if (ct === 'image/svg+xml') return '.svg';
  if (ct === 'image/x-icon' || ct === 'image/vnd.microsoft.icon') return '.ico';
  if (ct.startsWith('image/')) {
    const urlExt = extname(new URL(fallbackUrl).pathname).toLowerCase();
    return ICON_EXTENSIONS.has(urlExt) ? urlExt : '.png';
  }
  return null;
}

function looksLikeImageBuffer(buf: Uint8Array, ext: string): boolean {
  if (buf.byteLength < 24) return false;
  if (ext === '.png') return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  if (ext === '.jpg' || ext === '.jpeg') return buf[0] === 0xff && buf[1] === 0xd8;
  if (ext === '.webp') return buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46;
  if (ext === '.ico') {
    return buf[0] === 0x00 && buf[1] === 0x00 && (buf[2] === 0x01 || buf[2] === 0x02) && buf[3] === 0x00;
  }
  if (ext === '.svg') {
    const head = Buffer.from(buf.subarray(0, 256)).toString('utf8').trimStart();
    return head.startsWith('<svg') || head.startsWith('<?xml');
  }
  return true;
}

/** Pick the best icon entry from an MCP/Plugin `icons` array (prefer raster PNG/WebP over SVG). */
export function pickBestIcon(icons: readonly McpProtocolIcon[] | undefined): string | undefined {
  if (!icons?.length) return undefined;
  const scored = icons
    .filter(item => typeof item?.src === 'string' && item.src.trim().length > 0)
    .map(item => {
      const src = item.src.trim();
      const mime = (item.mimeType ?? '').toLowerCase();
      let score = 0;
      if (mime.includes('png') || src.toLowerCase().endsWith('.png') || src.startsWith('data:image/png')) {
        score += 30;
      } else if (mime.includes('webp') || src.toLowerCase().endsWith('.webp')) {
        score += 25;
      } else if (mime.includes('jpeg') || mime.includes('jpg')) {
        score += 20;
      } else if (
        mime.includes('svg') ||
        src.toLowerCase().endsWith('.svg') ||
        src.startsWith('data:image/svg')
      ) {
        score += 10;
      }
      if (!item.theme) score += 5;
      return { src, score };
    })
    .sort((a, b) => b.score - a.score);
  return scored[0]?.src;
}

/** Extract the registrable root domain from a URL (e.g. `https://mcp.linear.app/mcp` -> `linear.app`). */
export function extractRootDomain(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    if (!host || host === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':')) {
      return null;
    }
    const parts = host.split('.').filter(Boolean);
    if (parts.length < 2) return null;
    const lastTwo = parts.slice(-2).join('.');
    if (KNOWN_SECOND_LEVEL_TLDS.has(lastTwo) && parts.length >= 3) {
      return parts.slice(-3).join('.');
    }
    return lastTwo;
  } catch {
    return null;
  }
}

async function findCachedIcon(cacheDir: string, cacheKey: string): Promise<string | null> {
  const hash = createHash('sha256').update(cacheKey).digest('hex').slice(0, 24);
  for (const ext of ['.png', '.webp', '.jpg', '.ico', '.svg']) {
    const candidate = join(cacheDir, `${hash}${ext}`);
    try {
      await access(candidate);
      if (await fileExists(candidate)) return candidate;
    } catch {
      /* miss */
    }
  }
  return null;
}

/** Download a remote icon URL into `<home>/cache/icons/` atomically and return the local file path. */
export async function cacheRemoteIcon(
  home: string,
  iconUrl: string,
  cacheKey = iconUrl,
): Promise<string | null> {
  if (!iconUrl.startsWith('https://') && !iconUrl.startsWith('http://')) return null;
  const cacheDir = join(home, 'cache', 'icons');
  const existing = await findCachedIcon(cacheDir, cacheKey);
  if (existing) return existing;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(iconUrl, {
      signal: controller.signal,
      redirect: 'follow',
      headers: { 'user-agent': 'Wivyn/2.0 (IconFetcher)' },
    });
    if (!response.ok) return null;
    const contentType = response.headers.get('content-type') ?? '';
    const ext = extFromContentType(contentType, response.url || iconUrl);
    if (!ext) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_ICON_BYTES) return null;
    if (!looksLikeImageBuffer(bytes, ext)) return null;

    await mkdir(cacheDir, { recursive: true, mode: 0o700 });
    const hash = createHash('sha256').update(cacheKey).digest('hex').slice(0, 24);
    const outPath = join(cacheDir, `${hash}${ext}`);
    await atomicWriteFile(outPath, bytes, { mode: 0o600, createDir: false });
    return outPath;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Resolve a plugin's official icon synchronously from local files / data URIs,
 * or return an HTTPS URL if declared in manifest.
 */
export async function resolveLocalPluginIcon(
  pluginDir: string,
  manifestIcon?: string,
  manifestIcons?: readonly McpProtocolIcon[],
): Promise<string | undefined> {
  const declared = manifestIcon?.trim() || pickBestIcon(manifestIcons);
  if (declared) {
    if (declared.startsWith('data:image/')) return declared;
    if (declared.startsWith('https://') || declared.startsWith('http://')) return declared;
    const resolved = resolve(pluginDir, declared);
    if (
      isInsideRoot(pluginDir, resolved) &&
      ICON_EXTENSIONS.has(extname(resolved).toLowerCase()) &&
      (await fileExists(resolved))
    ) {
      return resolved;
    }
  }
  for (const rel of STANDARD_ICON_PATHS) {
    const candidate = resolve(pluginDir, rel);
    if (await fileExists(candidate)) return candidate;
  }
  return undefined;
}

/**
 * Resolve and cache the official brand icon for a remote domain (e.g. `linear.app` -> cached PNG path).
 * Tries Apple Touch Icon, direct favicon, and high-res Google Favicon service as fallback.
 */
export async function resolveDomainIcon(home: string, rawUrl: string): Promise<string | null> {
  const domain = extractRootDomain(rawUrl);
  if (!domain) return null;
  const cacheDir = join(home, 'cache', 'icons');
  const cacheKey = `domain:${domain}`;
  const existing = await findCachedIcon(cacheDir, cacheKey);
  if (existing) return existing;

  const candidates = [
    `https://${domain}/apple-touch-icon.png`,
    `https://${domain}/favicon.png`,
    `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=128`,
    `https://${domain}/favicon.ico`,
  ];
  for (const url of candidates) {
    const cached = await cacheRemoteIcon(home, url, cacheKey);
    if (cached) return cached;
  }
  return null;
}

/**
 * Resolve the best official icon for an MCP server:
 * 1. Official MCP protocol `serverInfo.icons`
 * 2. Owning plugin's icon (if provided)
 * 3. Official domain icon for remote HTTP MCP servers (e.g. Linear, Figma, Notion)
 */
export async function resolveMcpOfficialIcon(
  home: string,
  options: {
    serverInfoIcons?: readonly McpProtocolIcon[] | undefined;
    websiteUrl?: string | undefined;
    serverUrl?: string | undefined;
    pluginIcon?: string | undefined;
  },
): Promise<string | undefined> {
  const fromProtocol = pickBestIcon(options.serverInfoIcons);
  if (fromProtocol) {
    if (fromProtocol.startsWith('data:image/')) return fromProtocol;
    if (fromProtocol.startsWith('https://') || fromProtocol.startsWith('http://')) {
      const cached = await cacheRemoteIcon(home, fromProtocol);
      return cached ?? fromProtocol;
    }
  }
  if (options.pluginIcon) {
    if (options.pluginIcon.startsWith('https://') || options.pluginIcon.startsWith('http://')) {
      const cached = await cacheRemoteIcon(home, options.pluginIcon);
      return cached ?? options.pluginIcon;
    }
    return options.pluginIcon;
  }
  const urlForDomain = options.websiteUrl ?? options.serverUrl;
  if (urlForDomain) {
    const fromDomain = await resolveDomainIcon(home, urlForDomain);
    if (fromDomain) return fromDomain;
  }
  return undefined;
}
