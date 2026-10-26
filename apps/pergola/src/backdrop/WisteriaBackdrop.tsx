import { useEffect, useRef } from 'react';
import { useAppearance } from '@/appearance/appearance-store';
import { cn } from '@/lib/utils';

type Art = { glyphs: string[]; tones: string[] };

const COLUMNS = 372;
const ROWS = 125;
/** Tones 1–7 are wisteria, 8–9 leaves; 0 is empty. The night version's gold specks stay out of the light theme. */
const TONES = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
// A monospace cell is about 0.6em wide; the art was drawn on square-ish 0.6 × 1 cells.
const ROW_PER_COLUMN = 1 / 0.6;
/** Width over height of the whole art. */
const ASPECT = COLUMNS / (ROWS * ROW_PER_COLUMN);

/**
 * Paints the art onto a canvas at a given width: one pass per tone, each tone in its own colour. Text this large would
 * cost the layout engine dearly as DOM; as pixels it is drawn once and the moving light only re-composites it. CSS
 * scales the canvas to its box, so a resize only stretches the old pixels until the next paint.
 */
function paint(canvas: HTMLCanvasElement, art: Art, palette: 'pale' | 'lit', width: number) {
  const ratio = window.devicePixelRatio || 1;
  const cell = width / COLUMNS;
  const row = cell * ROW_PER_COLUMN;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(row * ROWS * ratio);
  const context = canvas.getContext('2d');
  if (!context) return;
  const styles = getComputedStyle(canvas);
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.font = `${palette === 'lit' ? 700 : 400} ${row}px ${styles.getPropertyValue('--font-mono')}`;
  context.textBaseline = 'top';
  // Stretch the font's own advance to exactly one cell, so every column lands where the art put it.
  const advance = context.measureText('M').width || cell;
  context.scale(cell / advance, 1);
  for (const tone of TONES) {
    context.fillStyle = styles.getPropertyValue(`--vine-${palette}-${tone}`);
    art.glyphs.forEach((glyphs, y) => {
      const tones = art.tones[y]!;
      let line = '';
      for (let x = 0; x < glyphs.length; x++) line += tones[x] === tone ? glyphs[x] : ' ';
      if (line.trim()) context.fillText(line, 0, y * row);
    });
  }
}

/** A lit copy that stays still, for the pool of light low on the left. Copying pixels is far cheaper than painting text. */
function copy(from: HTMLCanvasElement, to: HTMLCanvasElement) {
  to.width = from.width;
  to.height = from.height;
  to.getContext('2d')?.drawImage(from, 0, 0);
}

// Where the still pool of light sits, in the art's own coordinates (WIVYN-49).
const POOL = 'radial-gradient(34% 30% at 20% 80%, #000 18%, rgb(0 0 0 / .5) 55%, transparent 100%)';

/**
 * 月下紫藤 by day (WIVYN-48, WIVYN-49): the full wisteria photo as a faint ASCII ink draft that covers its box, cropped
 * like a photo, with a slow purple light drifting across it and a still pool of light low on the left; strokes in the
 * light turn deep violet. The noble half of the brand pair; decoration only, hidden from assistive technology, still
 * under reduced motion. Its data loads on demand. The owner picks the light's colour and strength, whether it drifts
 * and whether the pool shows (WIVYN-52).
 */
export function WisteriaBackdrop({ className }: { className?: string }) {
  const stage = useRef<HTMLDivElement>(null);
  const pale = useRef<HTMLCanvasElement>(null);
  const lit = useRef<HTMLCanvasElement>(null);
  const pool = useRef<HTMLCanvasElement>(null);
  const { light: tint, drift, pool: pooled } = useAppearance();

  useEffect(() => {
    let art: Art | null = null;
    let live = true;
    let painted = 0;
    // A new light needs the lit art repainted in its palette, which the root already carries by now.
    let settle: ReturnType<typeof setTimeout> | undefined;
    const draw = () => {
      const width = stage.current?.clientWidth ?? 0;
      if (!art || !width || width === painted || !pale.current || !lit.current || !pool.current) return;
      painted = width;
      paint(pale.current, art, 'pale', width);
      paint(lit.current, art, 'lit', width);
      copy(lit.current, pool.current);
    };
    void import('./wisteria.json').then(module => { if (live) { art = module.default; draw(); } });
    // A sidebar sliding open resizes the box every frame; repainting each time stalls the slide, so wait until it rests.
    const observer = new ResizeObserver(() => { clearTimeout(settle); settle = setTimeout(draw, 150); });
    if (stage.current) observer.observe(stage.current);
    return () => { live = false; clearTimeout(settle); observer.disconnect(); };
  }, [tint]);

  // The light is a window that drifts over the art, with the lit art inside sliding back so it stays aligned with the
  // pale art beneath. Both move by transform alone, so the compositor carries them and nothing is laid out or repainted.
  // Resting, the light holds where reduced motion holds it.
  const light = cn('absolute -top-1/4 h-[150%] w-[58%]', drift ? 'left-0 animate-beam will-change-transform motion-reduce:left-[21%] motion-reduce:animate-none' : 'left-[21%]');
  const glow = { opacity: 'var(--vine-glow)' };
  return (
    <div aria-hidden="true" className={cn('pointer-events-none overflow-hidden select-none [container-type:size]', className)}>
      {/* Cover: as wide as the box, or wider when the box is tall, then centred; the top of the art always shows. */}
      <div ref={stage} className="absolute top-0 left-1/2 -translate-x-1/2" style={{ width: `max(100cqw, ${ASPECT} * 100cqh)` }}>
        <div className={cn(light, 'bg-[radial-gradient(closest-side,var(--vine-light),transparent)]')} style={glow} />
        <div className={cn('absolute inset-0', !pooled && 'hidden')} style={{ ...glow, background: 'radial-gradient(34% 30% at 20% 80%, var(--vine-light), transparent)' }} />
        <canvas ref={pale} className="relative block h-auto w-full" />
        <canvas ref={pool} className={cn('absolute inset-0 h-auto w-full', !pooled && 'hidden')} style={{ ...glow, maskImage: POOL }} />
        <div className={light} style={{ ...glow, maskImage: 'radial-gradient(closest-side, #000 30%, rgb(0 0 0 / .55) 62%, transparent 100%)' }}>
          <canvas ref={lit} className={cn('absolute top-1/6 left-0 h-auto w-[172.414%]', drift ? 'animate-beam-hold will-change-transform motion-reduce:-translate-x-[21%] motion-reduce:animate-none' : '-translate-x-[21%]')} />
        </div>
      </div>
    </div>
  );
}
