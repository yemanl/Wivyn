import { memo, type ComponentProps } from 'react';
import { defaultRehypePlugins, Streamdown, type CodeHighlighterPlugin, type Components, type ExtraProps, type StreamdownTranslations } from 'streamdown';
import { cn } from '@/lib/utils';
import { languageOf, tokens, tokensNow } from './highlighter';
import { InlineCode, Link } from './links';
import { MermaidBlock } from './MermaidBlock';

// Streamdown asks for tokens synchronously and takes a callback for the async load.
const code: CodeHighlighterPlugin = {
  name: 'shiki',
  type: 'code-highlighter',
  getSupportedLanguages: () => [],
  getThemes: () => ['github-light', 'github-light'],
  supportsLanguage: language => languageOf(language) !== null,
  highlight({ code, language }, done) {
    const now = tokensNow(code, language);
    if (now) return { tokens: now };
    void tokens(code, language).then(lines => { if (lines) done?.({ tokens: lines }); });
    return null;
  },
};

// Headings in a reply are section labels, not titles: the same quiet 13px whatever the level (WIVYN-48),
// so an answer never shouts. They stay real headings for screen readers.
const label = 'mt-3 mb-1 text-[13px] leading-5 font-semibold tracking-[.04em] text-muted-foreground first:mt-0';
const heading = (Tag: 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6') =>
  function Heading({ className, node: _node, ...props }: ComponentProps<'h1'> & ExtraProps) { return <Tag className={cn(label, className)} {...props} />; };

const components: Components = {
  a: Link, inlineCode: InlineCode,
  h1: heading('h1'), h2: heading('h2'), h3: heading('h3'), h4: heading('h4'), h5: heading('h5'), h6: heading('h6'),
  ul: ({ className, node: _node, ...props }) => <ul className={cn('list-outside list-disc pl-5 whitespace-normal marker:text-petal', className)} {...props} />,
  ol: ({ className, node: _node, ...props }) => <ol className={cn('list-outside list-decimal pl-5 whitespace-normal marker:text-subtle-foreground', className)} {...props} />,
};
// Harden marks relative links such as `src/a.ts` as blocked. Links are gated by `Link` and again by Main, and the
// window loads nothing outside wivyn://app, so raw HTML is still sanitised but harden has nothing left to guard.
const rehypePlugins = [defaultRehypePlugins.raw!, defaultRehypePlugins.sanitize!];

const translations: Partial<StreamdownTranslations> = { copyCode: '复制代码', copied: '已复制' };

/**
 * Wivyn's words as Markdown. Streamdown sanitises raw HTML; copy lives on code blocks
 * only, never under a message. Links and file paths open through Main (`links.tsx`). `streaming` lets an unfinished block render while the live item grows.
 * The mode stays `streaming` for saved text too: static mode is a different element tree, so switching
 * would remount every block (and re-highlight code) at the moment a live answer is saved.
 * ```mermaid blocks go to MermaidBlock (pele) instead of Streamdown's own mermaid support, which stays off.
 */
export const Markdown = memo(function Markdown({ text, streaming = false, className }: { text: string; streaming?: boolean; className?: string }) {
  return (
    <Streamdown
      className={cn('min-w-0 text-read', className)}
      mode="streaming"
      isAnimating={streaming}
      {...streaming && { caret: 'block' as const }}
      plugins={{ code, renderers: [{ language: 'mermaid', component: MermaidBlock }] }}
      components={components}
      rehypePlugins={rehypePlugins}
      controls={{ code: { copy: true, download: false }, table: false, mermaid: false, image: false }}
      linkSafety={{ enabled: false }}
      lineNumbers={false}
      translations={translations}
    >
      {text}
    </Streamdown>
  );
});
