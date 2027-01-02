import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { ConversationId, ToolExecutionApi } from '@earendil-works/pi-durable';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { createCodingTools } from '@earendil-works/pi-durable/tools';
import { SubmissionSchema } from '@wivyn/protocol';
import { extractFileOps } from '../../runtime/context-files.js';
import type { ModuleTool } from '../../runtime/module.js';
import { chunk, gateway, openCore, settled, streamed } from '../../testing/core.js';
import { createContextCapture } from '../../testing/harness/controls.js';
import { createApplyPatchTool, parsePatch, PatchParseError } from './apply-patch.js';
import { FileConcurrencyTracker, wrapReadWithSnapshot } from './file-concurrency.js';
import { wrapReadTool } from './read-format.js';

function makeApi(conversationId: number, cwd: string): ToolExecutionApi {
  return {
    conversationId: conversationId as ConversationId,
    env: new NodeExecutionEnv({ cwd }),
  } as unknown as ToolExecutionApi;
}

function firstText(result: Awaited<ReturnType<ModuleTool['execute']>>): string {
  if (result.kind === 'sleep' || result.kind === 'wait') return '';
  return (result.output ?? [])
    .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
    .map(part => part.text)
    .join('\n');
}

function toolTurn(
  response: import('node:http').ServerResponse,
  calls: Array<{ id: string; name: string; arguments: Record<string, unknown> }>,
) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (let i = 0; i < calls.length; i++) {
    const call = calls[i]!;
    response.write(
      chunk(
        {
          tool_calls: [
            {
              index: i,
              id: call.id,
              type: 'function',
              function: { name: call.name, arguments: JSON.stringify(call.arguments) },
            },
          ],
        },
        null,
      ),
    );
  }
  response.write(chunk({}, 'tool_calls'));
  response.end('data: [DONE]\n\n');
}

test('parsePatch parses Add, Update, Move, and Delete hunks and rejects malformed patches', () => {
  const parsed = parsePatch(
    [
      '*** Begin Patch',
      '*** Add File: created.ts',
      '+export const created = true;',
      '*** Update File: old.ts',
      '*** Move to: renamed.ts',
      '@@ export function greet()',
      ' const x = 1;',
      '-return x;',
      '+return x + 1;',
      '*** Delete File: gone.ts',
      '*** End Patch',
    ].join('\n'),
  );
  assert.equal(parsed.length, 3);
  assert.deepEqual(parsed[0], { kind: 'add', path: 'created.ts', contents: 'export const created = true;\n' });
  assert.equal(parsed[1]?.kind, 'update');
  if (parsed[1]?.kind === 'update') {
    assert.equal(parsed[1].path, 'old.ts');
    assert.equal(parsed[1].moveTo, 'renamed.ts');
    assert.equal(parsed[1].chunks.length, 1);
    assert.equal(parsed[1].chunks[0]!.changeContext, 'export function greet()');
  }
  assert.deepEqual(parsed[2], { kind: 'delete', path: 'gone.ts' });

  assert.throws(() => parsePatch('not a patch'), PatchParseError);
  assert.throws(() => parsePatch('*** Begin Patch\n*** End Patch'), PatchParseError);
  assert.throws(
    () => parsePatch('*** Begin Patch\n*** Add File: a.txt\nmissing plus\n*** End Patch'),
    PatchParseError,
  );
});

test('apply_patch executes Add, Update, Move, Delete atomically and pre-validates across files on mismatch or stale-read', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-apply-patch-unit-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  await mkdir(project, { recursive: true });

  await writeFile(join(project, 'keep.ts'), 'export const a = 1;\nexport const b = 2;\n', 'utf8');
  await writeFile(join(project, 'rename-me.ts'), 'export const name = "old";\n', 'utf8');
  await writeFile(join(project, 'remove-me.ts'), 'obsolete\n', 'utf8');

  const tracker = new FileConcurrencyTracker();
  const rawRead = (createCodingTools().tools ?? []).find(item => item.name === 'read')!;
  const readTool = wrapReadWithSnapshot(wrapReadTool({ ...rawRead, effect: 'none' }), tracker);
  const patchTool = createApplyPatchTool(tracker);

  const apiA = makeApi(1, project);
  const apiB = makeApi(2, project);

  await readTool.execute({ path: 'keep.ts' }, apiA, BACKGROUND_CONTEXT);
  await readTool.execute({ path: 'keep.ts' }, apiB, BACKGROUND_CONTEXT);
  await readTool.execute({ path: 'rename-me.ts' }, apiA, BACKGROUND_CONTEXT);

  // 1. Multi-file pre-validation: if hunk #2 fails to match, hunk #1 (Add) and hunk #3 (Delete) MUST NOT touch disk!
  const atomicFail = await patchTool.execute(
    {
      patch: [
        '*** Begin Patch',
        '*** Add File: should-not-exist.ts',
        '+export const nope = 1;',
        '*** Update File: keep.ts',
        '@@',
        '-export const DOES_NOT_EXIST = 999;',
        '+export const a = 2;',
        '*** Delete File: remove-me.ts',
        '*** End Patch',
      ].join('\n'),
    },
    apiA,
    BACKGROUND_CONTEXT,
  );
  assert.ok(atomicFail.kind !== 'sleep' && atomicFail.kind !== 'wait');
  assert.equal(atomicFail.isError, true);
  await assert.rejects(stat(join(project, 'should-not-exist.ts')), { code: 'ENOENT' });
  assert.equal(await readFile(join(project, 'keep.ts'), 'utf8'), 'export const a = 1;\nexport const b = 2;\n');
  assert.equal(await readFile(join(project, 'remove-me.ts'), 'utf8'), 'obsolete\n');

  // 2. Successful cross-file Add + Update + Move + Delete in one call.
  const okRes = await patchTool.execute(
    {
      patch: [
        '*** Begin Patch',
        '*** Add File: nested/added.ts',
        '+export const added = 1;',
        '*** Update File: keep.ts',
        '@@',
        '-export const a = 1;',
        '+export const a = 10;',
        '*** Update File: rename-me.ts',
        '*** Move to: moved/renamed.ts',
        '@@',
        '-export const name = "old";',
        '+export const name = "new";',
        '*** Delete File: remove-me.ts',
        '*** End Patch',
      ].join('\n'),
    },
    apiA,
    BACKGROUND_CONTEXT,
  );
  assert.ok(okRes.kind !== 'sleep' && okRes.kind !== 'wait');
  assert.equal(Boolean(okRes.isError), false);
  assert.match(firstText(okRes), /A nested\/added\.ts/);
  assert.match(firstText(okRes), /M keep\.ts/);
  assert.match(firstText(okRes), /R rename-me\.ts -> moved\/renamed\.ts/);
  assert.match(firstText(okRes), /D remove-me\.ts/);

  assert.equal(await readFile(join(project, 'nested/added.ts'), 'utf8'), 'export const added = 1;\n');
  assert.equal(await readFile(join(project, 'keep.ts'), 'utf8'), 'export const a = 10;\nexport const b = 2;\n');
  await assert.rejects(stat(join(project, 'rename-me.ts')), { code: 'ENOENT' });
  assert.equal(await readFile(join(project, 'moved/renamed.ts'), 'utf8'), 'export const name = "new";\n');
  await assert.rejects(stat(join(project, 'remove-me.ts')), { code: 'ENOENT' });

  // 3. Same conversation can apply a follow-up patch immediately (snapshot refreshed automatically).
  const seqRes = await patchTool.execute(
    {
      patch: [
        '*** Begin Patch',
        '*** Update File: keep.ts',
        '@@',
        '-export const b = 2;',
        '+export const b = 20;',
        '*** End Patch',
      ].join('\n'),
    },
    apiA,
    BACKGROUND_CONTEXT,
  );
  assert.ok(seqRes.kind !== 'sleep' && seqRes.kind !== 'wait');
  assert.equal(Boolean(seqRes.isError), false);
  assert.equal(await readFile(join(project, 'keep.ts'), 'utf8'), 'export const a = 10;\nexport const b = 20;\n');

  // 4. Stale-read pre-validation blocks cross-file patch from Conversation B BEFORE creating `b-only.ts`!
  const staleRes = await patchTool.execute(
    {
      patch: [
        '*** Begin Patch',
        '*** Add File: b-only.ts',
        '+export const bOnly = true;',
        '*** Update File: keep.ts',
        '@@',
        '-export const a = 10;',
        '+export const a = 999;',
        '*** End Patch',
      ].join('\n'),
    },
    apiB,
    BACKGROUND_CONTEXT,
  );
  assert.ok(staleRes.kind !== 'sleep' && staleRes.kind !== 'wait');
  assert.equal(staleRes.isError, true);
  assert.equal((staleRes.details as { code?: string })?.code, 'stale_read');
  await assert.rejects(stat(join(project, 'b-only.ts')), { code: 'ENOENT' });
  assert.equal(await readFile(join(project, 'keep.ts'), 'utf8'), 'export const a = 10;\nexport const b = 20;\n');
});

test('apply_patch replaces edit/write completely and integrates with changes, rewind, codemode, and file-ops', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-apply-patch-e2e-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = await realpath(await mkdtemp(join(root, 'proj-')));
  const srcA = join(project, 'a.ts');
  const srcMove = join(project, 'old.ts');
  const dstMove = join(project, 'new.ts');
  const added = join(project, 'extra.ts');
  const cmAdded = join(project, 'from-cm.ts');
  await writeFile(srcA, 'export const a = 0;\n', 'utf8');
  await writeFile(srcMove, 'export const moved = 0;\n', 'utf8');

  let offeredTools: string[] = [];
  let step = 0;

  const server = await gateway((body, response) => {
    const req = body as { messages?: Array<{ role: string; content?: unknown }>; tools?: Array<{ function: { name: string } }> };
    if (step === 0) {
      offeredTools = (req.tools ?? []).map(item => item.function.name);
      step += 1;
      toolTurn(response, [
        {
          id: 'p1',
          name: 'apply_patch',
          arguments: {
            patch: [
              '*** Begin Patch',
              '*** Update File: a.ts',
              '@@',
              '-export const a = 0;',
              '+export const a = 1;',
              '*** Update File: old.ts',
              '*** Move to: new.ts',
              '@@',
              '-export const moved = 0;',
              '+export const moved = 1;',
              '*** Add File: extra.ts',
              '+export const extra = 1;',
              '*** End Patch',
            ].join('\n'),
          },
        },
        {
          id: 'cm1',
          name: 'codemode',
          arguments: {
            code: [
              'await tools.apply_patch({ patch: "*** Begin Patch\\n*** Add File: from-cm.ts\\n+export const cm = 1;\\n*** End Patch" });',
              'return "ok";',
            ].join('\n'),
          },
        },
      ]);
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Patched via apply_patch and codemode.'));
  });

  const capture = createContextCapture('apply-patch-cap');
  const core = await openCore(root, { env: server.env(), extra: [capture.module] });
  try {
    const conversationId = await core.root();
    await core.conversations.update({ action: 'project', conversationId, cwd: project });
    const reqId = randomUUID();
    await core.conversations.submit(
      SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: reqId, message: 'Apply cross-file patch.' }),
    );
    await settled(core, conversationId);

    // 1. Legacy edit/write are completely gone; apply_patch is exposed.
    assert.ok(offeredTools.includes('apply_patch'), 'apply_patch must be offered');
    assert.ok(!offeredTools.includes('write'), 'legacy write must be removed');
    assert.ok(!offeredTools.includes('edit'), 'legacy edit must be removed');

    // 2. Disk reflects all 4 files (including move and codemode nested apply_patch).
    assert.equal(await readFile(srcA, 'utf8'), 'export const a = 1;\n');
    await assert.rejects(stat(srcMove), { code: 'ENOENT' });
    assert.equal(await readFile(dstMove, 'utf8'), 'export const moved = 1;\n');
    assert.equal(await readFile(added, 'utf8'), 'export const extra = 1;\n');
    assert.equal(await readFile(cmAdded, 'utf8'), 'export const cm = 1;\n');

    // 3. `changes.list` recorded every file cleanly.
    const listed = await core.changes.list({ conversationId });
    const turnSummary = listed.turns.find(item => item.requestId === reqId);
    assert.ok(turnSummary);
    const byDisplay = new Map(turnSummary.files.map(f => [f.displayPath, f.action]));
    assert.equal(byDisplay.get('a.ts'), 'modified');
    assert.equal(byDisplay.get('old.ts'), 'deleted');
    assert.equal(byDisplay.get('new.ts'), 'created');
    assert.equal(byDisplay.get('extra.ts'), 'created');
    assert.equal(byDisplay.get('from-cm.ts'), 'created');

    // 4. `extractFileOps` captures direct multi-file apply_patch AND nested codemode apply_patch.
    const native = await capture.context.use('conversations').resolve(conversationId);
    const entries = (await native.entries({ order: 'ascending' }, 200, undefined, BACKGROUND_CONTEXT)).items;
    const ops = extractFileOps(entries);
    for (const expected of ['a.ts', 'old.ts', 'new.ts', 'extra.ts', 'from-cm.ts']) {
      assert.ok(ops.modifiedFiles.includes(expected), `expected ${expected} in modifiedFiles: ${JSON.stringify(ops.modifiedFiles)}`);
    }

    // 5. `rewind.apply` cleanly reverses the entire multi-file patch + move + codemode add!
    const preview = await core.rewind.preview({ conversationId, requestId: reqId });
    assert.ok(preview.files.every(f => f.status === 'clean'));
    await core.rewind.apply({
      operationId: randomUUID(),
      conversationId,
      requestId: reqId,
      previewToken: preview.previewToken,
      mode: 'conversation_and_files',
    });
    assert.equal(await readFile(srcA, 'utf8'), 'export const a = 0;\n');
    assert.equal(await readFile(srcMove, 'utf8'), 'export const moved = 0;\n');
    await assert.rejects(stat(dstMove), { code: 'ENOENT' });
    await assert.rejects(stat(added), { code: 'ENOENT' });
    await assert.rejects(stat(cmAdded), { code: 'ENOENT' });
  } finally {
    await core.close();
    await server.close();
  }
});
