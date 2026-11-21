import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatNumberedLines, wrapReadTool } from './read-format.js';
import type { ModuleTool } from '../../runtime/module.js';

test('formatNumberedLines aligns 1-based line numbers and respects offset', () => {
  assert.equal(formatNumberedLines(''), '');
  assert.equal(formatNumberedLines('alpha\nbeta\n'), '1| alpha\n2| beta');
  assert.equal(
    formatNumberedLines('line9\nline10\nline11', 9),
    ' 9| line9\n10| line10\n11| line11',
  );
});

test('wrapReadTool numbers text reads and leaves images and errors untouched', async () => {
  const textTool: ModuleTool = {
    name: 'read',
    description: 'Read a file.',
    parameters: {},
    execute: async () => ({ output: [{ type: 'text', text: 'first\nsecond' }] }),
  } as unknown as ModuleTool;

  const wrappedText = wrapReadTool(textTool);
  const res = await wrappedText.execute({ path: 'a.ts', offset: 10 }, {} as never, {} as never);
  assert.deepEqual(res.output, [{ type: 'text', text: '10| first\n11| second' }]);

  const imageTool: ModuleTool = {
    name: 'read',
    description: 'Read a file.',
    parameters: {},
    execute: async () => ({ output: [{ type: 'image', data: 'abc', mimeType: 'image/png' }] }),
  } as unknown as ModuleTool;

  const wrappedImage = wrapReadTool(imageTool);
  const imgRes = await wrappedImage.execute({ path: 'a.png' }, {} as never, {} as never);
  assert.deepEqual(imgRes.output, [{ type: 'image', data: 'abc', mimeType: 'image/png' }]);
});
