import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { linkTarget, VineError } from '@wivyn/accord';

/** How the OS opens each kind; `executable` lets the opener avoid running what the owner meant to read. */
export type LinkOpener = { web(url: string): Promise<void>; file(path: string, executable: boolean): Promise<void> };

/**
 * Opens a link from Wivyn's answer. Main reads the target itself and never trusts the renderer's reading.
 * Relative paths use the conversation's cwd. Tilde paths always use the owner's home.
 */
export async function openLink(target: string, opener: LinkOpener, cwd = homedir(), home = homedir()): Promise<void> {
  const link = linkTarget(target);
  if (!link) throw new VineError('invalid_link');
  if (link.kind === 'file') {
    const path = resolve(link.path.startsWith('~/') || link.path === '~' ? home : cwd, link.path.replace(/^~(?=\/|$)/, '.'));
    const file = await stat(path).catch(() => null);
    if (!file?.isFile()) throw new VineError('file_unavailable');
    try { await opener.file(path, (file.mode & 0o111) !== 0); } catch { throw new VineError('open_failed'); }
    return;
  }
  try { await opener.web(link.url); } catch { throw new VineError('open_failed'); }
}
