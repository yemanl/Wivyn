import { StringDecoder } from 'node:string_decoder';
import { stripVTControlCharacters } from 'node:util';

const ESC = '\u001b';
/** An escape still waiting for its end: a lone ESC, a CSI before its final byte, an OSC before its terminator. */
const UNFINISHED = /^\u001b(?:\[[0-?]*[ -/]*|\][^\u0007]*)?$/;
/** Longer than an escape a chunk would cut, so a held-back tail is never ordinary text. */
const ESCAPE_MAX = 64;

/** Where the text's unfinished end starts: an escape still waiting for its end, or a `\r` that may begin `\r\n`. */
function unfinishedAt(text: string) {
  const escIndex = text.lastIndexOf(ESC);
  if (escIndex >= 0 && text.length - escIndex < ESCAPE_MAX && UNFINISHED.test(text.slice(escIndex))) return escIndex;
  return text.endsWith('\r') ? text.length - 1 : text.length;
}

/**
 * Turns one stream's bytes into plain text as they arrive: UTF-8 decoded, terminal escapes (colours, cursor moves)
 * dropped and line ends made `\n`. A character, an escape or a line end a chunk cuts off waits for the rest; `end`
 * flushes it.
 */
export function plainText() {
  const decoder = new StringDecoder('utf8');
  let held = '';
  const plain = (text: string) => stripVTControlCharacters(text).replace(/\r\n?/g, '\n');
  return {
    write(chunk: Buffer) {
      const text = held + decoder.write(chunk);
      const end = unfinishedAt(text);
      held = text.slice(end);
      return plain(text.slice(0, end));
    },
    end: () => plain(held + decoder.end()),
  };
}

/**
 * A process's output: its latest `limit` characters, at positions counted from the process's start, so a reader that
 * fell behind learns how much it missed.
 */
export class OutputBuffer {
  #text = '';
  /** The position of the first character kept. */
  #start = 0;

  constructor(private readonly limit: number) {}

  /** The position after the last character written. */
  get end() { return this.#start + this.#text.length; }

  append(text: string) {
    this.#text += text;
    const over = this.#text.length - this.limit;
    if (over > 0) {
      this.#text = this.#text.slice(over);
      this.#start += over;
    }
  }

  /**
   * The last `max` characters after `after` (the start when omitted), the characters skipped between `after` and them,
   * and the position to read from next.
   */
  read(after = 0, max = this.limit) {
    const position = Math.min(after, this.end);
    const from = Math.max(position, this.#start, this.end - max);
    return { text: this.#text.slice(from - this.#start), skipped: from - position, next: this.end };
  }
}

/** A separate incremental view for the model. The window retains its own absolute scrollback cursor. */
export class HeadTail {
  #head = '';
  #tail = '';
  #length = 0;

  constructor(private readonly limit: number) {}

  append(text: string) {
    this.#length += text.length;
    const take = Math.max(0, Math.floor(this.limit / 2) - this.#head.length);
    this.#head += text.slice(0, take);
    this.#tail = (this.#tail + text.slice(take)).slice(-Math.ceil(this.limit / 2));
  }

  drain() {
    const skipped = this.#length - this.#head.length - this.#tail.length;
    const result = skipped
      ? this.#head.replace(/[\uD800-\uDBFF]$/, '') + '\n[' + skipped + ' characters omitted]\n' + this.#tail.replace(/^[\uDC00-\uDFFF]/, '')
      : this.#head + this.#tail;
    this.#length = 0;
    this.#head = this.#tail = '';
    return result;
  }
}
