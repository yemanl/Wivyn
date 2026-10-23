type EnterKey = { key: string; shiftKey: boolean; keyCode: number; isComposing: boolean };

/**
 * Enter sends and Shift+Enter breaks the line. IME safety: Enter that confirms a composition must
 * never send. Some engines end composition before keydown, so keyCode 229 counts as composing too.
 */
export function sendsOnEnter(event: EnterKey, composing: boolean) {
  return event.key === 'Enter' && !event.shiftKey && !composing && !event.isComposing && event.keyCode !== 229;
}
