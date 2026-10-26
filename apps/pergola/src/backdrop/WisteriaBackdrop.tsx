import { useEffect, useRef } from 'react';
import { cn } from '@/lib/utils';

type Art = { glyphs: string[]; tones: string[] };

const COLUMNS = 372;
const ROWS = 125;
/** Tones 1–7 are wisteria, 8–9 leaves; 0 is empty. The night version's gold specks stay out of the light theme. */
const TONES = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
// A monospace cell is about 0.6em wide; the art was drawn on square-ish 0.6 × 1 cells.
const ROW_PER_COLUMN = 1 / 0.6;

/** The art's height for a given width, so the caller can reserve its space. */
export const backdropHeight = (width: number) => width / COLUMNS * ROW_PER_COLUMN * ROWS;

/**
 * Paints the art once per size onto a canvas: one pass per tone, each tone in its own colour. Text this large would
 * cost the layout engine dearly as DOM; as pixels it is drawn once and the moving light only re-composites it.
 */
function paint(canvas: HTMLCanvasElement, art: Art, palette: 'pale' | 'lit', width: number) {
  const ratio = window.devicePixelRatio || 1;
  const cell = width / COLUMNS;
  const row = cell * ROW_PER_COLUMN;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(row * ROWS * ratio);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${row * ROWS}px`;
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

/**
 * 月下紫藤 by day (WIVYN-48): the full wisteria photo as a faint ASCII ink draft, with a slow purple light that
 * turns the strokes it passes deep violet. The noble half of the brand pair; decoration only, hidden from
 * assistive technology, still under reduced motion. Its data loads on demand, so only the start page pays for it.
 */
export function WisteriaBackdrop({ className }: { className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const pale = useRef<HTMLCanvasElement>(null);
  const lit = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let art: Art | null = null;
    let live = true;
    const draw = () => {
      const width = box.current?.clientWidth ?? 0;
      if (!art || !width || !pale.current || !lit.current) return;
      paint(pale.current, art, 'pale', width);
      paint(lit.current, art, 'lit', width);
    };
    void import('./wisteria.json').then(module => { if (live) { art = module.default; draw(); } });
    const observer = new ResizeObserver(draw);
    if (box.current) observer.observe(box.current);
    return () => { live = false; observer.disconnect(); };
  }, []);

  const beam = 'radial-gradient(closest-side, #000 30%, rgb(0 0 0 / .55) 62%, transparent 100%)';
  return (
    <div ref={box} aria-hidden="true" className={cn('pointer-events-none relative overflow-hidden select-none', className)}>
      <div className="absolute -top-1/4 left-0 h-[150%] w-[58%] animate-beam-tint bg-[radial-gradient(closest-side,var(--vine-light),transparent)] motion-reduce:left-[21%] motion-reduce:animate-none" />
      <canvas ref={pale} className="relative block" />
      <canvas ref={lit} className="absolute inset-0 animate-beam motion-reduce:animate-none"
        style={{ maskImage: beam, maskSize: '58% 150%', maskRepeat: 'no-repeat', maskPosition: '50% 50%' }} />
    </div>
  );
}
