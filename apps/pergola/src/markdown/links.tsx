import type { ComponentProps, MouseEvent } from 'react';
import { codePath, linkTarget } from '@wivyn/accord';
import { toast } from 'sonner';
import { bridge } from '@/lib/bridge';
import { cn } from '@/lib/utils';
import type { ExtraProps } from 'streamdown';

// The window never navigates; Main opens the target outside it (web in the browser, files in a text editor).
function open(target: string) {
  void Promise.resolve().then(() => bridge().openLink(target)).catch((error: unknown) => {
    toast.error(error instanceof Error && error.message === 'file_unavailable' ? `找不到文件：${target}` : `无法打开：${target}`);
  });
}

/** A Markdown link. Hrefs Main would refuse (javascript:, anchors, half-streamed links) stay plain text. */
export function Link({ href, children, className, node: _node, ...props }: ComponentProps<'a'> & ExtraProps) {
  if (!href || !linkTarget(href)) return <span className={className}>{children}</span>;
  const click = (event: MouseEvent) => { event.preventDefault(); open(href); };
  return <a {...props} href={href} title={href} onClick={click} className={cn('wrap-anywhere font-medium text-primary underline underline-offset-2', className)}>{children}</a>;
}

/** Inline code; a file path in backticks opens in the editor. */
export function InlineCode({ children, className, node: _node, ...props }: ComponentProps<'code'> & ExtraProps) {
  const path = typeof children === 'string' && codePath(children) ? children : null;
  const code = (
    <code {...props} data-streamdown="inline-code" className={cn('rounded-sm bg-tint px-1.5 py-px font-mono text-[13px] text-highlight-foreground', path && 'underline decoration-dotted underline-offset-4 group-hover:decoration-solid', className)}>
      {children}
    </code>
  );
  if (!path) return code;
  return <button type="button" title="在编辑器中打开" onClick={() => open(path)} className="group cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-ring">{code}</button>;
}
