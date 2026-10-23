import { createCssVariablesTheme, createHighlighterCore, type HighlighterCore, type ThemedToken } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import { bundledLanguages } from 'shiki/langs';

/**
 * One shiki highlighter for every code view. Colours are CSS variables (`--shiki-*` in theme.css),
 * so code takes the 藤雾 tokens like everything else. The JavaScript regex engine needs no WASM,
 * which the desktop CSP would refuse; each language's grammar loads the first time it is seen.
 */
const theme = createCssVariablesTheme({ name: 'wivyn', variablePrefix: '--shiki-' });
type Language = keyof typeof bundledLanguages;
export type Lines = ThemedToken[][];

let instance: HighlighterCore | null = null;
let starting: Promise<HighlighterCore> | null = null;
const grammars = new Map<Language, Promise<void>>();

export function languageOf(name: string): Language | null {
  // The bundle lists aliases (ts, sh, py) beside the full names.
  const key = name.trim().toLowerCase();
  return key in bundledLanguages ? key as Language : null;
}

/** The language a file path's extension names, if shiki knows it. */
export function languageOfPath(path: string) {
  const name = path.split('/').pop() ?? '';
  const dot = name.lastIndexOf('.');
  return dot > 0 ? languageOf(name.slice(dot + 1)) : null;
}

/** Tokens right away when the grammar is loaded, else null. Unknown languages stay plain text. */
export function tokensNow(code: string, language: string): Lines | null {
  const lang = languageOf(language);
  if (!lang || !instance?.getLoadedLanguages().includes(lang)) return null;
  return instance.codeToTokensBase(code, { lang, theme: 'wivyn' });
}

/** Tokens once the highlighter and the grammar are loaded; null for an unknown language. */
export async function tokens(code: string, language: string): Promise<Lines | null> {
  const lang = languageOf(language);
  if (!lang) return null;
  starting ??= createHighlighterCore({ themes: [theme], langs: [], engine: createJavaScriptRegexEngine() });
  instance = await starting;
  if (!grammars.has(lang)) grammars.set(lang, instance.loadLanguage(bundledLanguages[lang]));
  await grammars.get(lang);
  return instance.codeToTokensBase(code, { lang, theme: 'wivyn' });
}
