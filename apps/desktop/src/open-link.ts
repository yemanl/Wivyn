import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { linkTarget, type OpenLinkReply } from '@wivyn/accord';

/** How the OS opens each kind; `executable` lets the opener avoid running what the owner meant to read. */
export type LinkOpener = { web(url: string): Promise<void>; file(path: string, executable: boolean): Promise<void> };

/**
 * Opens a link from Wivyn's answer. Main reads the target itself and never trusts the renderer's reading.
 * Relative paths resolve against the home directory, which is every conversation's working directory
 * until conversations carry their own (Tendril's default, ADR-0014).
 */
export async function openLink(target: string, opener: LinkOpener, home = homedir()): Promise<OpenLinkReply> {
  const link = linkTarget(target);
  if (!link) return { ok: false, code: 'invalid_link' };
  if (link.kind === 'file') {
    const path = resolve(home, link.path.replace(/^~(?=\/|$)/, '.'));
    const file = await stat(path).catch(() => null);
    if (!file?.isFile()) return { ok: false, code: 'file_unavailable' };
    try { await opener.file(path, (file.mode & 0o111) !== 0); } catch { return { ok: false, code: 'open_failed' }; }
    return { ok: true };
  }
  try { await opener.web(link.url); } catch { return { ok: false, code: 'open_failed' }; }
  return { ok: true };
}
