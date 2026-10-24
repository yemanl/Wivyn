import { memo } from 'react';
import { defaultRehypePlugins, Streamdown, type CodeHighlighterPlugin, type Components, type StreamdownTranslations } from 'streamdown';
import { cn } from '@/lib/utils';
import { languageOf, tokens, tokensNow } from './highlighter';
import { InlineCode, Link } from './links';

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

const components: Components = { a: Link, inlineCode: InlineCode };
// Harden marks relative links such as `src/a.ts` as blocked. Links are gated by `Link` and again by Main, and the
// window loads nothing outside wivyn://app, so raw HTML is still sanitised but harden has nothing left to guard.
const rehypePlugins = [defaultRehypePlugins.raw!, defaultRehypePlugins.sanitize!];

const translations: Partial<StreamdownTranslations> = { copyCode: '复制代码', copied: '已复制' };

/**
 * Wivyn's words as Markdown. Streamdown sanitises raw HTML; copy lives on code blocks
 * only, never under a message. Links and file paths open through Main (`links.tsx`). `streaming` lets an unfinished block render while the live item grows.
 * The mode stays `streaming` for saved text too: static mode is a different element tree, so switching
 * would remount every block (and re-highlight code) at the moment a live answer is saved.
 */
export const Markdown = memo(function Markdown({ text, streaming = false, className }: { text: string; streaming?: boolean; className?: string }) {
  return (
    <Streamdown
      className={cn('min-w-0 text-read', className)}
      mode="streaming"
      isAnimating={streaming}
      {...streaming && { caret: 'block' as const }}
      plugins={{ code }}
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
