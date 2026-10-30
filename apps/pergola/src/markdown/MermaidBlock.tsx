import { memo, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChartNetwork, Code2, Copy, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import { mount, type MountOptions, type Mounted } from 'pele';
import { toast } from 'sonner';
import type { CustomRendererProps } from 'streamdown';
import { cn } from '@/lib/utils';
import { nextView, PARSE_LIMITS } from './mermaid-view';

// The window CSP (`style-src 'self'`) strips every injected inline style attribute, and pele writes its theme
// variables and `max-width` exactly there. So the SVG never goes in as HTML: it is parsed, and each style
// attribute is moved into the CSSOM (`element.style.cssText`, which the CSP does not check) before insertion.
// Pele escapes diagram text and filters links and styles; `links: false, images: false` keeps an untrusted
// diagram from emitting any link or image request at all (docs/SECURITY.md).
const sanitize = (svg: string): Node => {
  const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
  for (const element of [root, ...root.querySelectorAll('[style]')]) {
    const declarations = element.getAttribute('style');
    if (declarations === null) continue;
    element.removeAttribute('style');
    (element as HTMLElement | SVGElement).style.cssText = declarations;
  }
  return root;
};

const control = 'flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground';
const toggled = 'flex h-6 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground';

function Control({ title, icon, onClick, label }: { title: string; icon: ReactNode; onClick: () => void; label?: string }) {
  return (
    <button type="button" title={title} aria-label={title} onClick={onClick} className={label ? toggled : control}>
      {icon}
      {label && <span>{label}</span>}
    </button>
  );
}

/**
 * A ```mermaid block in an answer, rendered as an inline SVG themed by the `--pele-*` tokens (theme.css).
 * While the answer streams, a diagram that does not parse yet holds the last frame that did, or a quiet code
 * draft before the first one (mermaid-view.ts); a diagram that still fails once the stream ends becomes a
 * plain-text diagnosis with the line and reason. Diagnoses and sources render as text nodes only — diagram
 * text is never trusted as HTML.
 */
export const MermaidBlock = memo(function MermaidBlock({ code, isIncomplete }: CustomRendererProps) {
  const id = useId();
  const hostRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef<Mounted | null>(null);
  const [lastGood, setLastGood] = useState<string | null>(null);
  const [showSource, setShowSource] = useState(false);
  const [copied, setCopied] = useState(false);

  const options = useMemo<MountOptions>(() => ({
    ...PARSE_LIMITS,
    idPrefix: `pele-${id.replace(/[^a-zA-Z0-9_-]/g, '')}-`,
    links: false,
    images: false,
    zoom: { always: true, controls: false },
    sanitize,
  }), [id]);

  const view = useMemo(() => nextView({ source: code, isIncomplete, lastGood }), [code, isIncomplete, lastGood]);
  const chart = view.kind === 'diagram' && !showSource;

  useEffect(() => {
    if (view.kind === 'diagram') setLastGood(view.source);
  }, [view]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || view.kind !== 'diagram') return;
    mountedRef.current ??= mount(host, view.source, options);
    mountedRef.current.update(view.source, options);
  }, [view, options]);

  useEffect(() => () => { mountedRef.current?.destroy(); mountedRef.current = null; }, []);

  const copy = () => {
    void navigator.clipboard.writeText(code).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    }).catch(() => toast.error('复制失败'));
  };

  return (
    <figure className="group relative my-4 rounded-xl border border-input bg-surface" data-streamdown="mermaid-block">
      <figcaption className="flex h-8 items-center justify-between px-3">
        <span className="font-mono text-xs lowercase text-subtle-foreground">mermaid</span>
        <div className="flex items-center gap-0.5 opacity-40 transition-opacity duration-200 group-hover:opacity-100 focus-within:opacity-100">
          {view.kind === 'diagram' && (
            <>
              <Control title="缩小" icon={<ZoomOut className="h-3.5 w-3.5" />} onClick={() => mountedRef.current?.zoom?.zoomBy(1 / 1.25)} />
              <Control title="放大" icon={<ZoomIn className="h-3.5 w-3.5" />} onClick={() => mountedRef.current?.zoom?.zoomBy(1.25)} />
              <Control title="重置视图" icon={<RotateCcw className="h-3.5 w-3.5" />} onClick={() => mountedRef.current?.zoom?.reset()} />
            </>
          )}
          {view.kind === 'error' && (
            <Control
              title={showSource ? '查看诊断' : '查看源码'}
              icon={showSource ? <ChartNetwork className="h-3.5 w-3.5" /> : <Code2 className="h-3.5 w-3.5" />}
              onClick={() => setShowSource(shown => !shown)}
              label={showSource ? '诊断' : '源码'}
            />
          )}
          {view.kind === 'diagram' && (
            <Control
              title={showSource ? '查看图表' : '查看代码'}
              icon={showSource ? <ChartNetwork className="h-3.5 w-3.5" /> : <Code2 className="h-3.5 w-3.5" />}
              onClick={() => setShowSource(shown => !shown)}
              label={showSource ? '图表' : '代码'}
            />
          )}
          <Control title={copied ? '已复制' : '复制代码'} icon={<Copy className="h-3.5 w-3.5" />} onClick={copy} label={copied ? '已复制' : '复制'} />
        </div>
      </figcaption>
      <div className="overflow-hidden px-3 pb-3">
        <div ref={hostRef} hidden={!chart} />
        {view.kind === 'draft' && (
          <pre className="m-0 whitespace-pre-wrap break-words font-mono text-[13px] leading-6 text-subtle-foreground">{code}</pre>
        )}
        {view.kind === 'error' && !showSource && (
          <div>
            <p className="m-0 text-[13px] text-muted-foreground">这份图表没有画出来：</p>
            <pre className="m-0 mt-1 whitespace-pre-wrap break-words font-mono text-[13px] leading-6 text-rose-ink">
              {view.diagnostic}
            </pre>
          </div>
        )}
        {showSource && view.kind !== 'draft' && (
          <pre className="m-0 whitespace-pre-wrap break-words font-mono text-[13px] leading-6">{view.source}</pre>
        )}
      </div>
    </figure>
  );
});
