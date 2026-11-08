/**
 * What the owner is typing after a trigger: `@` where a word starts, `/` at the start of the message. `query` is the
 * text from the trigger to the caret; `start` and `end` bound the whole word it is in, which a suggestion replaces.
 */
export type Trigger = { readonly char: '@' | '/'; readonly query: string; readonly start: number; readonly end: number };

/**
 * The trigger the caret is in, or null. None while an input method is composing: its letters are not text yet, and the
 * menu opens on what it commits. An `@` right after a Latin letter, a digit or `_.+-` belongs to an email address; after
 * Chinese it starts a mention. The full-width `＠` and `／` of a Chinese input method count as `@` and `/`.
 */
export function triggerAt(text: string, caret: number, composing: boolean): Trigger | null {
  if (composing) return null;
  const before = text.slice(0, caret);
  const rest = (pattern: RegExp) => caret + (pattern.exec(text.slice(caret))?.[0].length ?? 0);
  const command = /^[/／]([^\s/／]*)$/u.exec(before);
  if (command) return { char: '/', query: command[1]!, start: 0, end: rest(/^[^\s/／]*/u) };
  const mention = /(?<![\w.+-])[@＠]([^\s@＠]*)$/u.exec(before);
  if (mention) return { char: '@', query: mention[1]!, start: mention.index, end: rest(/^[^\s@＠]*/u) };
  return null;
}

/** The text with the trigger's word replaced by `insert`, and where the caret goes: right after it. */
export function applySuggestion(text: string, trigger: Trigger, insert = '') {
  return { text: text.slice(0, trigger.start) + insert + text.slice(trigger.end), caret: trigger.start + insert.length };
}

/** The entry `step` away from `active` in a menu of `count`, wrapping around at either end. */
export const moveActive = (active: number, step: number, count: number) => count ? (active + step + count) % count : 0;

/** Whether a command fits what the owner typed after `/`: its name or the words that describe it hold it. */
export function commandFits(query: string, name: string, words: string) {
  const wanted = query.trim().toLowerCase();
  return name.toLowerCase().includes(wanted) || words.toLowerCase().includes(wanted);
}
