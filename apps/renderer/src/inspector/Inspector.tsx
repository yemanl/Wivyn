import { Check, Copy } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/** Copies text and says so for a moment. Clipboard writes can be refused; then nothing claims success. */
export function useCopy() {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1_200);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = (text: string) => navigator.clipboard.writeText(text).then(() => setCopied(true), () => {});
  return [copied, copy] as const;
}

type Props = {
  label: string;
  /** Quiet facts after the label, e.g. size or source. */
  meta?: ReactNode;
  /** What Copy copies, and what is shown unless `children` gives another view of it. */
  text: string;
  /** Another plain-text view of `text`, e.g. a schema as a parameter list. */
  children?: ReactNode;
  mono?: boolean;
  /** Extra controls in the header, before Copy. */
  tools?: ReactNode;
};

/**
 * The read-only viewer for text Wivyn did not write: Skill instructions, MCP schemas. Bounded,
 * selectable and copyable; the text is shown as text and never parsed into controls or links.
 */
export function Inspector({ label, meta, text, children, mono = false, tools }: Props) {
  const [copied, copy] = useCopy();
  return (
    <figure className="overflow-hidden rounded-md border bg-background">
      <figcaption className="flex h-8 items-center gap-2 border-b pr-1 pl-3 text-xs text-subtle-foreground">
        <span className="font-medium text-muted-foreground">{label}</span>
        {meta && <span className="truncate">{meta}</span>}
        <div className="ml-auto flex items-center gap-0.5">
          {tools}
          <Button variant="ghost" size="icon-xs" aria-label={copied ? '已复制' : `复制${label}`} onClick={() => void copy(text)}>
            {copied ? <Check className="text-success" /> : <Copy />}
          </Button>
        </div>
      </figcaption>
      {children ?? <pre tabIndex={0} aria-label={label}
        className={cn('max-h-80 overflow-auto px-3 py-2.5 text-[13px] leading-relaxed text-muted-foreground break-words whitespace-pre-wrap select-text outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
          mono ? 'font-mono text-xs' : 'font-sans')}>
        {text}
      </pre>}
    </figure>
  );
}
