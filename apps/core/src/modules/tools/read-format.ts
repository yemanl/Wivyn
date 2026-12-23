import type { ModuleTool } from '../../runtime/module.js';

/**
 * Prefix every line of `text` with its 1-based line number (`12| code`), right-aligned to the widest line number
 * in the slice. Empty text stays empty; a single trailing newline does not produce a phantom blank line.
 */
export function formatNumberedLines(text: string, startLine = 1): string {
  if (!text) return text;
  const start = Number.isFinite(startLine) && startLine >= 1 ? Math.trunc(startLine) : 1;
  const lines = (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n');
  const width = String(start + lines.length - 1).length;
  return lines.map((line, index) => `${String(start + index).padStart(width)}| ${line}`).join('\n');
}

/**
 * Wrap Pi Durable's `read` tool so text reads return 1-based line numbers while leaving image reads,
 * empty files, errors, and truncation diagnostics untouched.
 */
export function wrapReadTool(tool: ModuleTool): ModuleTool {
  return {
    ...tool,
    description: `${tool.description} Text lines are prefixed with 1-based line numbers (e.g. "12| code").`,
    async execute(args, api, context) {
      const result = await tool.execute(args, api, context);
      if (result.kind === 'sleep' || result.kind === 'wait') return result;
      if (result.isError || !Array.isArray(result.output) || result.output.length === 0) return result;
      if (result.output.some(part => part.type !== 'text')) return result;
      const rawOffset = args && typeof args === 'object' ? (args as { offset?: unknown }).offset : undefined;
      const startLine = typeof rawOffset === 'number' && Number.isFinite(rawOffset) && rawOffset >= 1 ? Math.trunc(rawOffset) : 1;
      return {
        ...result,
        output: result.output.map(part =>
          part.type === 'text' ? { ...part, text: formatNumberedLines(part.text, startLine) } : part,
        ),
      };
    },
  };
}
