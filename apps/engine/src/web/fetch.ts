import { lookup } from 'node:dns/promises';
import { Agent as HttpAgent, request as httpRequest } from 'node:http';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';
import { connect, isIP } from 'node:net';
import type { Socket } from 'node:net';
import { connect as tlsConnect, checkServerIdentity as checkIdentity } from 'node:tls';
import { WEB_LIMITS } from '../../../../packages/contracts/src/web.js';
import { abortable, check, fail, publicAddress, publicUrl } from './policy.js';

export type WebTarget = { address: string; family: 4 | 6; hostname: string; tls: boolean; port: number };
/** Engine-owned test seams. Production uses system DNS and a pinned, certificate-verified socket. */
export interface WebFetchPorts {
  resolve?: (hostname: string) => Promise<readonly { address: string; family: number }[]>;
  dial?: (target: WebTarget, signal: AbortSignal) => Promise<Socket>;
}
async function dial(target: WebTarget, signal: AbortSignal): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const options = { host: target.address, port: target.port, family: target.family, signal };
    const socket = target.tls ? tlsConnect({ ...options, rejectUnauthorized: true,
      // Verify IP certificates too; TLS SNI is only appropriate for DNS names.
      ...(isIP(target.hostname) ? {} : { servername: target.hostname }),
      checkServerIdentity: (_hostname, cert) => checkIdentity(target.hostname, cert),
    }) : connect(options);
    const error = (cause: Error) => { socket.destroy(); reject(cause); };
    socket.once('error', error);
    socket.once(target.tls ? 'secureConnect' : 'connect', () => {
      socket.removeListener('error', error);
      resolve(socket);
    });
  });
}

function samePeer(actual: string | undefined, expected: string) {
  // IPv4 sockets can be reported in IPv4-mapped form; mapped URL/DNS destinations stay denied.
  const normalized = actual?.startsWith('::ffff:') ? actual.slice(7) : actual;
  if (!normalized || !publicAddress(normalized) || isIP(normalized) !== isIP(expected)) return false;
  if (isIP(expected) === 4) return normalized === expected;
  return new URL(`http://[${normalized}]/`).hostname === new URL(`http://[${expected}]/`).hostname;
}

async function read(url: URL, signal: AbortSignal, ports: WebFetchPorts, enabled: () => boolean) {
  check(signal);
  if (!enabled()) return fail('disabled');
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }] :
    await abortable((ports.resolve ?? (host => lookup(host, { all: true, verbatim: true })))(hostname), signal);
  check(signal);
  if (!addresses.length || addresses.length > 16 || addresses.some(a => !publicAddress(a.address) || isIP(a.address) !== a.family)) return fail('dns_denied');
  const selected = addresses[0]!;
  const target: WebTarget = { address: selected.address, family: selected.family as 4 | 6, hostname,
    tls: url.protocol === 'https:', port: url.protocol === 'https:' ? 443 : 80 };
  if (!enabled()) return fail('disabled');
  const socket = await (ports.dial ?? dial)(target, signal);
  try {
    check(signal);
    if (!enabled()) return fail('disabled');
    if (!samePeer(socket.remoteAddress, target.address)) return fail('peer_denied');
    const agent = target.tls ? new HttpsAgent({ keepAlive: false, maxSockets: 1 }) : new HttpAgent({ keepAlive: false, maxSockets: 1 });
    // Hand only the already connected and verified peer to Node; no second lookup or pool reuse.
    agent.createConnection = () => socket;
    try {
      return await new Promise<{ status: number; location?: string; media?: 'text/html' | 'text/plain'; body?: Buffer }>((resolve, reject) => {
        const request = (target.tls ? httpsRequest : httpRequest)(url, { agent, method: 'GET', signal,
          maxHeaderSize: 16_384, headers: { Accept: 'text/html, text/plain', 'Accept-Encoding': 'identity', 'User-Agent': 'Wivyn-Web/1' } }, response => {
          const status = response.statusCode ?? 0;
          if ([301, 302, 303, 307, 308].includes(status)) {
            const location = response.headers.location;
            response.destroy(); resolve({ status, ...(location === undefined ? {} : { location }) }); return;
          }
          void (async () => {
            try {
              if (status !== 200) return fail('fetch_unavailable');
              const type = response.headers['content-type'] ?? '';
              const match = /^(text\/html|text\/plain)(?:\s*;\s*charset\s*=\s*"?utf-8"?)?\s*$/i.exec(type);
              if (!match || (response.headers['content-encoding'] && response.headers['content-encoding'].toLowerCase() !== 'identity')) return fail('unsupported_media');
              const length = response.headers['content-length'];
              if (length && (!/^\d+$/.test(length) || Number(length) > WEB_LIMITS.bodyBytes)) return fail('limit_exceeded');
              const chunks: Buffer[] = []; let bytes = 0;
              for await (const chunk of response) {
                check(signal); bytes += Buffer.byteLength(chunk);
                if (bytes > WEB_LIMITS.bodyBytes) return fail('limit_exceeded');
                chunks.push(Buffer.from(chunk));
              }
              check(signal);
              resolve({ status, media: match[1]!.toLowerCase() as 'text/html' | 'text/plain', body: Buffer.concat(chunks) });
            } catch (error) { response.destroy(); reject(error); }
          })();
        });
        request.on('error', reject);
        request.end();
      });
    } finally { agent.destroy(); }
  } finally { socket.destroy(); }
}

export async function fetchPublicText(value: string, signal: AbortSignal, ports: WebFetchPorts, enabled: () => boolean) {
  let url = publicUrl(value);
  for (let redirects = 0; ; redirects++) {
    const result = await read(url, signal, ports, enabled);
    if (result.status === 200) {
      let text: string;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(result.body!); } catch { return fail('unsupported_media'); }
      if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text)) return fail('unsupported_media');
      return { fetchedUrl: url.href, mediaType: result.media!, ...extractText(text, result.media!) };
    }
    check(signal);
    if (redirects >= WEB_LIMITS.redirects) return fail('limit_exceeded');
    if (!result.location || result.location.length > WEB_LIMITS.url) return fail('url_denied');
    const next = publicUrl(new URL(result.location, url).href);
    if (url.protocol === 'https:' && next.protocol !== 'https:') return fail('url_denied');
    url = next;
  }
}

function entities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos|nbsp);/gi, (raw, entity: string) => {
    if (entity.startsWith('#')) {
      const n = entity[1]?.toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
      return n >= 32 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) && n !== 127 ? String.fromCodePoint(n) : ' ';
    }
    return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' } as Record<string, string>)[entity.toLowerCase()] ?? raw;
  });
}
export function extractText(body: string, media: 'text/html' | 'text/plain') {
  let title = ''; let text = body;
  if (media === 'text/html') {
    // Bounded deterministic token scan, never a DOM, renderer, script runner or subresource loader.
    const tokens = body.match(/<!--[\s\S]*?(?:-->|$)|<[^>]*(?:>|$)|[^<]+/g) ?? [];
    let hidden: string | undefined; let inTitle = false; const visible: string[] = []; const titles: string[] = [];
    for (const token of tokens) {
      if (token.startsWith('<!--')) continue;
      if (token.startsWith('<')) {
        const tag = /^<\s*(\/?)\s*([a-z0-9]+)/i.exec(token);
        if (!tag) continue;
        const name = tag[2]!.toLowerCase(); const closing = tag[1] === '/';
        if (hidden) { if (closing && name === hidden) hidden = undefined; continue; }
        if (!closing && ['script', 'style', 'template', 'noscript', 'iframe', 'object', 'svg'].includes(name)) { hidden = name; continue; }
        if (name === 'title') inTitle = !closing;
        visible.push(' '); continue;
      }
      if (hidden) continue;
      (inTitle ? titles : visible).push(token);
    }
    title = entities(titles.join(' ')).replace(/\s+/gu, ' ').trim();
    text = entities(visible.join(' ')).replace(/\s+/gu, ' ').trim();
  }
  const truncated = text.length > WEB_LIMITS.text || title.length > WEB_LIMITS.title;
  // Slice Unicode code points without cutting a surrogate pair at the output boundary.
  const clip = (s: string, n: number) => s.slice(0, n).replace(/[\uD800-\uDBFF]$/u, '');
  return { title: clip(title, WEB_LIMITS.title), text: clip(text, WEB_LIMITS.text), truncated };
}
