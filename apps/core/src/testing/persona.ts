import { readFile, readdir } from 'node:fs/promises';

export const mindModules = ['context', 'memory', 'emotion', 'self', 'pulse'] as const;
const terms: { zh: string[]; en: string[] } = JSON.parse(
  await readFile(new URL('./persona-terms.json', import.meta.url), 'utf8'),
);

export function personaHits(constants: Record<string, string>): string[] {
  return Object.entries(constants).flatMap(([key, value]) =>
    [
      ...terms.zh.filter(term => value.includes(term)),
      ...terms.en.filter(term =>
        new RegExp('\\b' + term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(value),
      ),
    ].map(term => key + ': ' + term),
  );
}

export async function checkMindPrompts(): Promise<void> {
  for (const name of mindModules) {
    const directory = new URL('../modules/' + name + '/', import.meta.url);
    const files = await readdir(directory).catch((error: NodeJS.ErrnoException): string[] => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    if (!files.includes('index.ts')) continue;
    if (!files.includes('prompts.ts'))
      throw new Error(name + ': enumerate prompt constants and defaults in prompts.ts');
    const { promptConstants } = (await import(new URL('prompts.ts', directory).href)) as {
      promptConstants: Record<string, string>;
    };
    if (!promptConstants || Object.values(promptConstants).some(value => typeof value !== 'string'))
      throw new Error(name + ': promptConstants must enumerate strings');
    // The initial SOUL base is intentionally personalized for the owner; keep background mind prompts neutral.
    const checked =
      name === 'context' || name === 'self'
        ? Object.fromEntries(Object.entries(promptConstants).filter(([key]) => key !== 'base'))
        : promptConstants;
    const hits = personaHits(checked);
    if (hits.length) throw new Error(name + ': prescribed persona: ' + hits.join(', '));
  }
}
