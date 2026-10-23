import { useEffect, useState } from 'react';
import { cn } from '@/lib/utils';
import { tokens, tokensNow, type Lines } from './highlighter';

/** Read-only code with line numbers from `startLine`; plain until the grammar loads. */
export function CodeView({ code, language, startLine = 1, className }: { code: string; language: string | null; startLine?: number; className?: string }) {
  const [lines, setLines] = useState<Lines | null>(() => language ? tokensNow(code, language) : null);
  useEffect(() => {
    let current = true;
    if (language) void tokens(code, language).then(result => { if (current) setLines(result); });
    return () => { current = false; };
  }, [code, language]);
  const rows: { content: string; color?: unknown }[][] = lines ?? code.split('\n').map(content => [{ content }]);
  const width = String(startLine + rows.length - 1).length;
  return (
    <pre className={cn('overflow-x-auto py-2 font-mono text-xs leading-5 text-(--shiki-foreground)', className)}>
      <code className="grid min-w-max">
        {rows.map((row, index) => (
          <span key={index} className="flex pr-3">
            <span className="shrink-0 select-none pr-3 pl-3 text-right text-disabled-foreground tabular-nums" style={{ width: `${width + 2}ch` }}>{startLine + index}</span>
            <span>{row.map((token, at) => <span key={at} style={typeof token.color === 'string' ? { color: token.color } : undefined}>{token.content}</span>)}{row.length === 0 && ' '}</span>
          </span>
        ))}
      </code>
    </pre>
  );
}
