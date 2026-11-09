import { z } from 'zod';
import { defineContract } from '../wire/contract.js';
import { ConversationProjectSchema } from './conversations/schemas.js';

/**
 * Links in Wivyn's answers (WIVYN-27). The renderer never navigates: it hands the target to Main, which opens a
 * web address in the browser and a file path in a text editor. Both sides read targets with `linkTarget`, so the
 * renderer only makes clickable what Main will accept, and Main never trusts the renderer's reading.
 */
export const MAX_LINK_LENGTH = 2_048;
export const OpenLinkRequestSchema = z.strictObject({ target: z.string().min(1).max(MAX_LINK_LENGTH) });
/** `path` is absolute, `~`-based, or relative to the conversation's working directory. */
export type LinkTarget = { kind: 'web'; url: string } | { kind: 'file'; path: string };

const WEB = new Set(['http:', 'https:', 'mailto:']);
// `src/a.ts:12:3` and GitHub's `src/a.ts#L12` point into a file; the editor opens the file.
const POSITION = /(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)$/;

/** What a link's href names; null for every other scheme (javascript:, data:, app protocols). */
export function linkTarget(href: string): LinkTarget | null {
  const value = href.trim();
  // In-page anchors and protocol-relative URLs name neither a file nor a full web address.
  if (!value || value.length > MAX_LINK_LENGTH || /[\u0000-\u001f\u007f]/.test(value) || /^(?:#|\?|\/\/)/.test(value)) return null;
  const scheme = /^([a-z][a-z\d+.-]*):/i.exec(value);
  // `README.md:3` looks like a scheme but is a file and a line.
  if (scheme && !/^[^/:]+:\d+(?::\d+)?$/.test(value)) {
    let url: URL;
    try { url = new URL(value); } catch { return null; }
    if (WEB.has(url.protocol)) return { kind: 'web', url: url.href };
    if (url.protocol === 'file:' && (url.host === '' || url.host === 'localhost')) return file(url.pathname);
    return null;
  }
  return file(value);
}

/** A code span that is a file path (`src/a.ts`, `~/notes.md:4`, `/etc/hosts`); prose in backticks stays text. */
export function codePath(text: string): LinkTarget | null {
  const value = text.trim().replace(POSITION, '');
  if (/\s/.test(value)) return null;
  const rooted = /^(?:\/|~\/)[^/]/.test(value);
  const relative = /^(?:\.{1,2}\/)?[\w.@-]+(?:\/[\w.@-]+)+$/.test(value) && /\.[a-z\d]{1,10}$/i.test(value);
  return rooted || relative ? linkTarget(text) : null;
}

function file(raw: string): LinkTarget | null {
  let path = raw.replace(POSITION, '');
  // Markdown and URLs percent-encode spaces and non-ASCII names.
  try { path = decodeURIComponent(path); } catch { return null; }
  return path && !path.includes('\0') ? { kind: 'file', path } : null;
}

/**
 * Implemented by the app, not the core: what needs the operating system. `openLink` errors: `invalid_link` (neither a web address
 * nor a file path), `file_unavailable` (not an existing regular file), `open_failed`. A relative path is read from
 * `cwd`, the conversation's project, or from home when it has none.
 */
export const desktop = defineContract({
  name: 'desktop',
  methods: {
    chooseDirectory: { input: z.strictObject({ defaultPath: ConversationProjectSchema.shape.cwd.optional() }), output: ConversationProjectSchema.shape.cwd.nullable() },
    openLink: { input: OpenLinkRequestSchema.extend({ cwd: ConversationProjectSchema.shape.cwd.nullable() }), output: z.null() },
  },
});
