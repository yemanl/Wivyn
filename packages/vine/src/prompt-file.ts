import { readFile } from 'node:fs/promises';

/**
 * A text file for a prompt section: trimmed and cut at `limit` characters, ending with a note that names the file so
 * the model can read the rest. Undefined when the file is missing, unreadable or empty, so the section is left out.
 */
export async function promptFile(path: string, limit: number): Promise<string | undefined> {
  let text: string;
  try { text = (await readFile(path, 'utf8')).trim(); } catch { return undefined; }
  if (!text) return undefined;
  return text.length > limit ? `${text.slice(0, limit)}\n[truncated: read ${path} for the rest]` : text;
}
