/**
 * 小藤团子 (WIVYN-48): a round dango with a sprig of wisteria clipped on top, drawn in monospace characters.
 * The sprig carries most of a state and the face does the rest. `frame` is pure: the same size, mood and
 * frame number always give the same drawing, so a paused or reduced-motion dango is just frame 0.
 */

export type Mood = 'queued' | 'thinking' | 'acting' | 'drafting' | 'settled' | 'stopped' | 'waiting' | 'failed';
export type DangoSize = 'm' | 's';

/** What a character is; the component maps each kind to a colour token. */
export type Ink = 'floret' | 'bloom' | 'stem' | 'body' | 'blush' | 'face' | 'wilt' | 'wilt-stem';
export type Glyph = { ch: string; ink: Ink; shape?: 'eye' | 'mouth' | 'open' };
export type Extra = { ch: string; left: number; top: number; tone: 'floret' | 'fog' | 'glint' | 'snip' | 'wilt' | 'zz'; opacity: number };
export type Frame = {
  width: number; height: number; font: number; cell: number;
  /** The lavender body behind the outline. */
  fill: { left: number; top: number; width: number; height: number; x: number; y: number };
  rows: { top: number; x: number; y: number; glyphs: Glyph[] }[];
  extras: Extra[];
};

const FONT = 7;
const CELL = 4.2;

// Rows above `sprig` are the sprig; E marks the eyes and m the mouth.
const shapes = {
  m: { sprig: 2, face: 3, rows: ['    o    ', '   o|o   ', "  ,-'-.  ", ' (~EmE~) ', "  `---'  "], florets: [[0, 4], [1, 3], [1, 5]] },
  s: { sprig: 1, face: 1, rows: [' o|o ', '(EmE)'], florets: [[0, 1], [0, 3]] },
} as const;

const ease = (t: number) => { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t); };
const spring = (t: number) => t <= 0 ? 0 : 1 - Math.exp(-6 * t) * Math.cos(11 * t);

export function frame(size: DangoSize, mood: Mood, f: number): Frame {
  const shape = shapes[size];
  const big = size === 'm';
  const n = shape.rows.length;
  const width = shape.rows[0].length * CELL;
  const chars = shape.rows.map(row => [...row]);
  const extras: Extra[] = [];
  let left = '•', right = '•', mouth = 'ω', look = 0, sway = 0, bx = 0, by = 0, tilt = 0, grey = false;
  let bloom: string[] = shape.florets.map(() => 'o');
  const blink = (every: number) => f % every < 2;

  if (mood === 'queued') {
    // Asleep with the sprig in bud; every few seconds a little hop and the eyes open.
    const t = f % 40, hop = t < 10 ? Math.sin(t / 10 * Math.PI) : 0;
    by = -hop * 3; bloom = bloom.map(() => '.');
    if (t >= 10) {
      left = '-'; right = '-';
      if (big) { const p = ((t - 10) % 15) / 15; extras.push({ ch: 'z', left: width - 4 + p * 5, top: FONT * 2 - p * 9, tone: 'zz', opacity: 1 - p }); }
    }
  } else if (mood === 'thinking') {
    // The sprig sways while it looks around; thought bubbles rise.
    sway = 1.8 * Math.sin(f / 5); look = Math.round(Math.sin(f / 11));
    if (blink(37)) { left = '-'; right = '-'; }
    if (big) for (let m = 0; m < 3; m++) {
      const p = ((f + m * 8) % 24) / 24;
      extras.push({ ch: '·oO'[m]!, left: width - 2 + Math.sin(f / 4 + m) * 1.5, top: FONT * 2.2 - p * 14, tone: 'floret', opacity: 1 - p });
    }
  } else if (mood === 'acting') {
    // Something tugs the sprig; the dango strains, then springs back.
    const t = (f % 30) / 30, pull = t < 0.3 ? ease(t / 0.3) : 1 - spring((t - 0.3) * 3);
    sway = pull * 3; bx = -pull * 0.8; by = -pull * 1.2;
    if (pull > 0.5) { left = '>'; right = '<'; }
  } else if (mood === 'drafting') {
    // Florets open one by one, · → o → O; once all are open it beams.
    const p = (f % 60) / 9;
    bloom = bloom.map((_, j) => p - j < 0 ? ' ' : p - j < 0.6 ? '.' : p - j < 1.4 ? 'o' : 'O');
    if (p > shape.florets.length + 1.5) { left = '^'; right = '^'; }
    by = Math.sin(f / 6) * 0.4;
  } else if (mood === 'settled') {
    // In full bloom and content, a gentle bob; a glint now and then.
    bloom = bloom.map(() => 'O'); left = '^'; right = '^';
    if (f > 0 && blink(29)) { left = '-'; right = '-'; }
    by = Math.sin(f / 9) * 0.6;
    if (big && f > 0 && f % 30 < 6) extras.push({ ch: '+', left: (shape.florets[0][1] + 1.4) * CELL, top: -FONT * 0.4, tone: 'glint', opacity: 1 - (f % 30) / 6 });
  } else if (mood === 'stopped') {
    // Snip: the top floret drops off, a startled face, then it settles. Frame 0 is the settled pose.
    const t = f === 0 ? 49 : f % 50;
    if (t < 8) look = 1;
    else {
      bloom[0] = t > 38 ? '.' : ' ';
      if (t < 24) { left = 'o'; right = 'o'; mouth = '.'; }
      const [row, col] = shape.florets[0];
      if (t < 28) extras.push({ ch: 'o', left: col * CELL + (t - 8) * 0.6, top: row * FONT + 0.12 * (t - 8) ** 2, tone: 'floret', opacity: Math.max(0, 1 - (t - 8) / 20) });
    }
    if (big && t < 10) extras.push({ ch: '8<', left: width * 0.6 + (1 - t / 10) * 8, top: FONT * 0.2, tone: 'snip', opacity: 1 });
  } else if (mood === 'waiting') {
    // The head tilts one way, then the other, looking at a little "?".
    const t = (f % 60) / 60, side = t < 0.5 ? 1 : -1, tt = (t % 0.5) / 0.5;
    tilt = f === 0 ? 0.6 : side * (tt < 0.25 ? spring(tt / 0.25 * 0.9) : tt < 0.8 ? 1 : 1 - ease((tt - 0.8) / 0.2));
    look = f === 0 ? 1 : side;
    if (blink(41) && f > 0) { left = '-'; right = '-'; }
    if (big) extras.push({ ch: '?', left: width - 1 + tilt * 2, top: FONT * 1.4 + Math.sin(f / 4) * 1.5, tone: 'fog', opacity: 1 });
  } else {
    // Failed: the sprig wilts and greys, the dango sinks a little and cries.
    const t = f === 0 ? 30 : f % 70, wilt = ease(t / 20);
    sway = wilt * 2.5; by = wilt * 1.2; grey = wilt > 0.4;
    if (wilt > 0.5) {
      left = 'T'; right = 'T'; mouth = '_';
      bloom = bloom.map((_, j) => j === 0 ? ' ' : '.');
      if (big && f > 0) {
        extras.push({ ch: '.', left: shape.rows[shape.face]!.indexOf('E') * CELL, top: (shape.face + 1) * FONT + (f % 8) * 1.3, tone: 'fog', opacity: 1 - (f % 8) / 8 });
        extras.push({ ch: 'o', left: width * 0.75, top: FONT * 0.6 + (t % 24) * 1.6, tone: 'wilt', opacity: Math.max(0, 1 - (t % 24) / 18) });
      }
    }
  }

  shape.florets.forEach(([row, col], j) => { chars[row]![col] = bloom[j]!; });
  // The eyes may glance one cell; the small dango has no room to.
  const face = chars[shape.face]!, glance = big ? look : 0;
  const e0 = face.indexOf('E'), e1 = face.lastIndexOf('E'), mi = face.indexOf('m');
  face[e0] = ' '; face[e1] = ' '; face[mi] = ' ';
  face[e0 + glance] = '\u0001'; face[e1 + glance] = '\u0002'; face[mi + glance] = '\u0003';
  const faceChars: Record<string, string> = { '\u0001': left, '\u0002': right, '\u0003': mouth };

  const rows = chars.map((row, i) => {
    const swayHere = i < shape.sprig ? sway * (shape.sprig - i) / shape.sprig : 0;
    return {
      top: i * FONT,
      x: bx + swayHere + tilt * 1.6 * (n - 1 - i) / Math.max(1, n - 1),
      y: by,
      glyphs: row.map((ch): Glyph => {
        const drawn = faceChars[ch];
        if (drawn) return { ch: drawn, ink: 'face', shape: drawn === 'ω' || drawn === '_' || drawn === '.' ? 'mouth' : 'eye' };
        if (i < shape.sprig) {
          if ('|\\/'.includes(ch)) return { ch, ink: grey ? 'wilt-stem' : 'stem' };
          if (ch === 'O') return { ch: 'o', ink: grey ? 'wilt' : 'bloom', ...big && { shape: 'open' as const } };
          return { ch, ink: grey ? 'wilt' : 'floret' };
        }
        return { ch, ink: ch === '~' ? 'blush' : 'body' };
      }),
    };
  });

  return {
    width, height: n * FONT, font: FONT, cell: CELL,
    fill: { left: (big ? 1.4 : 0.4) * CELL, top: (big ? 2.6 : 1.1) * FONT, width: (big ? 6.2 : 4.2) * CELL, height: (big ? 2.2 : 0.95) * FONT, x: bx + tilt * 0.4, y: by },
    rows, extras,
  };
}
