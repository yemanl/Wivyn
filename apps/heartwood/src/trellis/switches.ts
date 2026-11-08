import { randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

/** `~/.wivyn/vines.json`: the Vines the owner turned off. Settings writes it; the owner may edit it by hand. */
const SwitchesSchema = z.strictObject({ off: z.array(z.string().max(200)).max(256) });

const pathOf = (home: string) => join(home, 'vines.json');

/**
 * The names the owner turned off: none when the file does not exist, `undefined` when it cannot be read or is not
 * valid, so a half-written file changes nothing.
 */
export async function readSwitches(home: string): Promise<string[] | undefined> {
  let text: string;
  try { text = await readFile(pathOf(home), 'utf8'); } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? [] : undefined;
  }
  try { return SwitchesSchema.parse(JSON.parse(text)).off; } catch { return undefined; }
}

/** Replace the file atomically, with mode 0600. */
export async function writeSwitches(home: string, off: Iterable<string>): Promise<void> {
  const path = pathOf(home);
  const temporary = `${path}.${randomUUID()}`;
  await writeFile(temporary, JSON.stringify({ off: [...new Set(off)].sort() }, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  await rename(temporary, path);
}
