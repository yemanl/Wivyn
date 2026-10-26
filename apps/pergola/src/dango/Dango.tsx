import { cn } from '@/lib/utils';
import { frame, type DangoSize, type Extra, type Ink, type Mood } from './sprite';
import { useFrame } from './use-frame';

const inks: Record<Ink, string> = {
  floret: 'text-(--dango-floret)', bloom: 'text-(--dango-bloom)', stem: 'text-(--dango-stem)', body: 'text-(--dango-body)',
  blush: 'text-(--dango-blush)', face: 'text-foreground', wilt: 'text-(--dango-wilt)', 'wilt-stem': 'text-(--dango-wilt-stem)',
};
const tones: Record<Extra['tone'], string> = {
  floret: 'text-(--dango-floret)', fog: 'text-waiting', glint: 'text-(--dango-glint)', snip: 'text-(--dango-snip)', wilt: 'text-(--dango-wilt)', zz: 'text-disabled-foreground',
};
const shapes = { eye: 'scale-125', mouth: 'scale-90 translate-y-[.5px]', open: 'scale-130' } as const;
const px = (value: number) => `${value.toFixed(2)}px`;

/**
 * 小藤团子, Wivyn's mascot. It only carries feeling: what happened is always said in words or with ✓ and ×.
 * `playing` animates it on the shared clock; otherwise, and under reduced motion, it holds its still pose.
 * Decorative: the surrounding text names the state.
 */
export function Dango({ mood, size = 'm', playing = true, className }: { mood: Mood; size?: DangoSize; playing?: boolean; className?: string }) {
  const f = useFrame(playing);
  const { width, height, font, cell, fill, rows, extras } = frame(size, mood, f);
  const move = 'transition-transform duration-120 ease-linear motion-reduce:transition-none';
  return (
    <span aria-hidden="true" className={cn('relative block shrink-0 font-mono font-bold whitespace-pre select-none', className)}
      style={{ width, height, fontSize: font, lineHeight: `${font}px` }}>
      <i className={cn('absolute rounded-full bg-(--dango-fill)', move)}
        style={{ left: fill.left, top: fill.top, width: fill.width, height: fill.height, transform: `translate(${px(fill.x)}, ${px(fill.y)})` }} />
      {rows.map((row, i) => (
        <span key={i} className={cn('absolute left-0 flex', move)} style={{ top: row.top, transform: `translate(${px(row.x)}, ${px(row.y)})` }}>
          {row.glyphs.map((glyph, j) => (
            <span key={j} className={cn('inline-block text-center', inks[glyph.ink], glyph.shape && shapes[glyph.shape])} style={{ width: cell }}>{glyph.ch}</span>
          ))}
        </span>
      ))}
      {extras.map((extra, i) => (
        <span key={i} className={cn('absolute', tones[extra.tone])} style={{ left: px(extra.left), top: px(extra.top), opacity: extra.opacity }}>{extra.ch}</span>
      ))}
    </span>
  );
}

const BUD = '·oOo';

/** The progress mark for a step in work: a wisteria bud that opens and closes, instead of a spinner. */
export function Bud({ className }: { className?: string }) {
  const f = useFrame(true);
  return (
    <span aria-hidden="true" className={cn('inline-block w-3.5 shrink-0 text-center font-mono text-[13px] leading-3.5 font-bold text-primary', className)}>
      {BUD[Math.floor(f / 2) % BUD.length]}
    </span>
  );
}
