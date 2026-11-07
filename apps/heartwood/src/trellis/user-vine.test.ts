import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { errorCode, SubmissionSchema, type TranscriptItem } from '@wivyn/accord';
import { chunk, gateway, openHeartwood, settled, streamed } from '../fixtures/heartwood.js';

/** A user Vine as the owner or Wivyn writes it: one import, a tool, a method and an event. */
const NOTES = `import { defineTool, defineVine, method, Type, z } from '@wivyn/vine';

export default defineVine(ctx => {
  const notes: string[] = [];
  return {
    name: 'notes',
    description: 'Keeps notes while Wivyn runs.',
    tools: [{
      ...defineTool({
        name: 'note_add', description: 'Save a note.', parameters: Type.Object({ text: Type.String() }), replay: 'safe',
        async execute({ text }) {
          notes.push(text);
          ctx.emit('added', { count: notes.length });
          return { output: [{ type: 'text', text: \`Saved \${notes.length} note.\` }] };
        },
      }),
      effect: 'none',
    }],
    methods: { count: method(z.strictObject({}), z.number(), async () => notes.length) },
  };
});
`;

test('a user Vine written with @wivyn/vine adds a tool to real turns, serves a method and an event, and unloads when deleted', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-user-vine-'));
  const offered: boolean[] = [];
  // The model calls note_add once when it is offered and no tool result is in the history yet; otherwise it answers.
  const model = await gateway((body, response) => {
    const offers = body.tools?.some(tool => tool.function.name === 'note_add') ?? false;
    offered.push(offers);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (offers && !body.messages.some(message => message.role === 'tool')) {
      response.end(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'note_1', type: 'function', function: { name: 'note_add', arguments: JSON.stringify({ text: 'buy tea' }) } }] }) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n');
    } else response.end(streamed('Noted.'));
  });
  const heartwood = await openHeartwood(root, { env: model.env() });
  const file = join(root, 'home', 'extensions', 'notes.ts');
  const send = async (message: string) => {
    const conversationId = await heartwood.root();
    await heartwood.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message }));
    return settled(heartwood, conversationId);
  };
  try {
    await writeFile(file, NOTES);
    await heartwood.host.syncUserVines();
    const status = (await heartwood.trellis.vines({})).find(vine => vine.name === 'notes');
    assert.deepEqual([status?.status, status?.tools, status?.methods], ['loaded', [{ name: 'note_add', effect: 'none' }], [{ name: 'count', bare: true }]]);

    const first = await send('Remember to buy tea.');
    const call = first.items.find((item): item is Extract<TranscriptItem, { type: 'tool' }> => item.type === 'tool' && item.name === 'note_add');
    assert.deepEqual([call?.status, call?.output], ['done', 'Saved 1 note.']);
    assert.equal(await heartwood.host.call({ vine: 'notes', method: 'count', input: {} }), 1);
    assert.deepEqual(heartwood.events.filter(event => event.vine === 'notes'), [{ vine: 'notes', event: 'added', payload: { count: 1 } }]);

    await rm(file);
    await heartwood.host.syncUserVines();
    await assert.rejects(heartwood.host.call({ vine: 'notes', method: 'count', input: {} }), error => errorCode(error) === 'unknown_vine');
    await send('Anything else?');
    assert.deepEqual(offered, [true, true, false], 'the next turn no longer offers the tool');
  } finally { await heartwood.close(); await model.close(); await rm(root, { recursive: true, force: true }); }
});
