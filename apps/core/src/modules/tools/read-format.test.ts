import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fitNumberedReadOutput, formatNumberedLines, wrapReadTool } from './read-format.js';
import type { ModuleTool } from '../../runtime/module.js';

test('formatNumberedLines aligns 1-based line numbers and respects offset', () => {
  assert.equal(formatNumberedLines(''), '');
  assert.equal(formatNumberedLines('alpha\nbeta\n'), '1| alpha\n2| beta');
  assert.equal(
    formatNumberedLines('line9\nline10\nline11', 9),
    ' 9| line9\n10| line10\n11| line11',
  );
});

test('wrapReadTool numbers text reads (including structuredOutput) and leaves images and errors untouched', async () => {
  const textTool: ModuleTool = {
    name: 'read',
    description: 'Read a file.',
    parameters: {},
    execute: async () => ({
      output: [{ type: 'text', text: 'first\nsecond' }],
      structuredOutput: 'first\nsecond',
    }),
  } as unknown as ModuleTool;

  const wrappedText = wrapReadTool(textTool);
  const res = await wrappedText.execute({ path: 'a.ts', offset: 10 }, {} as never, {} as never);
  assert.ok(res.kind !== 'sleep' && res.kind !== 'wait');
  assert.deepEqual(res.output, [{ type: 'text', text: '10| first\n11| second' }]);
  assert.equal(res.structuredOutput, '10| first\n11| second');

  const imageBlock = { type: 'image', data: 'abc', mimeType: 'image/png' } as const;
  const imageTool: ModuleTool = {
    name: 'read',
    description: 'Read a file.',
    parameters: {},
    execute: async () => ({ output: [imageBlock], structuredOutput: imageBlock }),
  } as unknown as ModuleTool;

  const wrappedImage = wrapReadTool(imageTool);
  const imgRes = await wrappedImage.execute({ path: 'a.png' }, {} as never, {} as never);
  assert.ok(imgRes.kind !== 'sleep' && imgRes.kind !== 'wait');
  assert.deepEqual(imgRes.output, [imageBlock]);
  assert.deepEqual(imgRes.structuredOutput, imageBlock);
});

test('wrapReadTool bounds numbered output within outputLimits and keeps offset diagnostics exact', async () => {
  const maxBytes = 120;
  const allLines = Array.from({ length: 20 }, (_, i) => `row-${String(i + 1).padStart(2, '0')}`);
  // Raw first 16 lines fit in 111 bytes (< 120), but adding "16| " prefixes pushes them to ~175 bytes (> 120).
  const rawSlice = (offset: number) => allLines.slice(offset - 1, offset - 1 + 16).join('\n');

  const fakeRead: ModuleTool = {
    name: 'read',
    description: 'Read a file.',
    parameters: {},
    outputLimits: { maxBytes, maxLines: 2000 },
    execute: async (args: unknown) => {
      const offset = Number((args as { offset?: number }).offset ?? 1);
      const slice = rawSlice(offset);
      const sliceCount = slice.split('\n').length;
      const endLine = offset + sliceCount - 1;
      const truncated = endLine < allLines.length;
      return {
        output: [{ type: 'text' as const, text: slice }],
        structuredOutput: slice,
        ...(truncated
          ? {
              diagnostics: [
                {
                  severity: 'info' as const,
                  code: 'truncated',
                  message: `Showing lines ${offset}-${endLine} of ${allLines.length} (120B limit). Use offset=${endLine + 1} to continue.`,
                },
              ],
              details: {
                truncation: {
                  truncated: true,
                  truncatedBy: 'bytes',
                  totalLines: allLines.length,
                  outputLines: sliceCount,
                  outputBytes: Buffer.byteLength(slice, 'utf8'),
                  maxBytes,
                  maxLines: 2000,
                },
              },
            }
          : {}),
      };
    },
  } as unknown as ModuleTool;

  const wrapped = wrapReadTool(fakeRead);
  const collected: string[] = [];
  let offset = 1;
  for (let round = 0; round < 5; round++) {
    const res = await wrapped.execute({ path: 'file.txt', offset }, {} as never, {} as never);
    assert.ok(res.kind !== 'sleep' && res.kind !== 'wait');
    const firstPart = res.output?.[0];
    const text = firstPart?.type === 'text' ? firstPart.text : '';
    assert.equal(res.structuredOutput, text, `round ${round}: structuredOutput must match numbered output`);
    assert.ok(
      Buffer.byteLength(text, 'utf8') <= maxBytes,
      `round ${round}: numbered output ${Buffer.byteLength(text, 'utf8')}B exceeded ${maxBytes}B`,
    );
    const lines = text.split('\n');
    for (const line of lines) {
      collected.push(line.replace(/^\s*\d+\| /, ''));
    }
    const truncDiag = (res.diagnostics ?? []).find(d => d.code === 'truncated');
    if (!truncDiag) break;
    const match = truncDiag.message.match(/Showing lines (\d+)-(\d+) of (\d+).*Use offset=(\d+)/);
    assert.ok(match, `unexpected diagnostic: ${truncDiag.message}`);
    assert.equal(Number(match[1]), offset);
    assert.equal(Number(match[2]), offset + lines.length - 1);
    assert.equal(Number(match[3]), allLines.length);
    assert.equal(Number(match[4]), offset + lines.length);
    offset = Number(match[4]);
  }

  assert.deepEqual(collected, allLines, 'sequential offset reads must cover every line with zero loss');
});

test('fitNumberedReadOutput and wrapReadTool safely clip oversized single lines on UTF-8 boundaries', async () => {
  const maxBytes = 32;
  const line = '🚀'.repeat(8); // 32 UTF-8 bytes raw; adding "1| " (3 bytes) exceeds 32 bytes.
  const fitted = fitNumberedReadOutput(line, 1, maxBytes, 2000);
  assert.equal(fitted.trimmed, true);
  assert.ok(Buffer.byteLength(fitted.text, 'utf8') <= maxBytes);
  const hasLoneSurrogate = (s: string) =>
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);
  assert.equal(hasLoneSurrogate(fitted.text), false);
  assert.equal(fitted.singleLineTrimmedBytes, 28); // 7 * 4 bytes

  const singleLineTool: ModuleTool = {
    name: 'read',
    description: 'Read a file.',
    parameters: {},
    outputLimits: { maxBytes, maxLines: 2000 },
    execute: async () => ({
      output: [{ type: 'text' as const, text: line }],
      diagnostics: [
        {
          severity: 'warn' as const,
          code: 'truncated',
          message: `Line 1 is 100B, exceeds the 32B limit; showing its first 32B. Use bash: sed -n '1p' f.txt | tail -c +33`,
        },
      ],
    }),
  } as unknown as ModuleTool;

  const res = await wrapReadTool(singleLineTool).execute({ path: 'f.txt' }, {} as never, {} as never);
  assert.ok(res.kind !== 'sleep' && res.kind !== 'wait');
  const firstPart = res.output?.[0];
  const text = firstPart?.type === 'text' ? firstPart.text : '';
  assert.ok(Buffer.byteLength(text, 'utf8') <= maxBytes);
  assert.match(res.diagnostics?.[0]?.message ?? '', /showing its first 28B.*tail -c \+29/);
});
