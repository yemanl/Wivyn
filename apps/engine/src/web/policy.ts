import { isIP } from 'node:net';
import { WEB_LIMITS } from '../../../../packages/contracts/src/web.js';
import type { WebErrorCode } from '../../../../packages/contracts/src/web.js';

export class WebError extends Error {
  constructor(readonly code: WebErrorCode) { super(code); }
}
export const fail = (code: WebErrorCode): never => { throw new WebError(code); };

// Deliberately conservative: special-purpose ranges are not Web destinations.
export function publicAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a = 0, b = 0, c = 0] = address.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      address === '168.63.129.16' ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99) ||
        (b === 31 && c === 196) || (b === 52 && c === 193) || (b === 175 && c === 48))) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113));
  }
  if (isIP(address) !== 6 || address.includes('%')) return false;
  const expanded = address.toLowerCase().split('::');
  const left = expanded[0]!.split(':').filter(Boolean);
  const right = (expanded[1] ?? '').split(':').filter(Boolean);
  const words = [...left, ...Array(8 - left.length - right.length).fill('0'), ...right].map(x => parseInt(x, 16));
  const [a = 0, b = 0, c = 0] = words;
  return a >= 0x2000 && a <= 0x3fff && a !== 0x2002 &&
    !(a === 0x2001 && (b < 0x200 || b === 0xdb8)) && !(a === 0x3fff && b < 0x1000) &&
    !(a === 0x2620 && b === 0x4f && c === 0x8000);
}

export function publicUrl(value: string): URL {
  if (value.length > WEB_LIMITS.url || /[\s\u0000-\u001f\u007f\\]/u.test(value)) return fail('url_denied');
  let url: URL;
  try { url = new URL(value); } catch { return fail('url_denied'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      (url.port && url.port !== (url.protocol === 'https:' ? '443' : '80'))) return fail('url_denied');
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (isIP(host)) { if (!publicAddress(host)) return fail('url_denied'); }
  else if (host.length > 253 || !host.includes('.') || host.endsWith('.') ||
      !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
      /(?:^|\.)(?:localhost|local|internal|home|lan|test|invalid|example|onion)$/.test(host) ||
      host === 'metadata.google.internal') return fail('url_denied');
  if (url.href.length > WEB_LIMITS.url) return fail('url_denied');
  url.hash = '';
  return url;
}

export function check(signal: AbortSignal) {
  if (signal.aborted) throw signal.reason instanceof WebError ? signal.reason : new WebError('cancelled');
}
export function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason instanceof WebError ? signal.reason : new WebError('cancelled'));
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    if (signal.aborted) abort();
  });
}
