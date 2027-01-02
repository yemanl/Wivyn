import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AssistantMessage, ToolResultMessage, UserMessage } from '@earendil-works/pi-ai';
import type { EntryRecord } from '@earendil-works/pi-durable';
import { SubmissionSchema } from '@wivyn/protocol';
import { BACKGROUND_CONTEXT } from '../../runtime/module.js';
import { gateway, openCore, settled, streamed, toolCalls, type TestCore } from '../../testing/core.js';
import { createContextCapture } from '../../testing/harness/controls.js';
import { extractTurnCompletionEvidence, TurnEvidenceDoc } from '../conversations/evidence.js';

import { type Body, submit, lastUserText, toolMsgsAfterLastUser, durableEntries } from './test-support.js';

test('(f) M7 completion evidence counts nested edits/verifications once, detects stale verification, and survives replay without double-counting', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-codemode-evidence-'));
  const project = join(root, 'project');
  await mkdir(project, { recursive: true });
  await writeFile(join(project, 'app.js'), 'export const val = 1;\n', 'utf8');

  const server = await gateway((body: Body, response) => {
    const prompt = lastUserText(body);
    const tools = toolMsgsAfterLastUser(body);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });

    if (prompt.includes('FIX_AND_VERIFY_CM')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'cm-ev-1',
            name: 'codemode',
            arguments: {
              code: [
                'await tools.apply_patch({ patch: "*** Begin Patch\\n*** Update File: app.js\\n@@\\n-export const val = 1;\\n+export const val = 2;\\n*** End Patch" });',
                'const check = await tools.bash({ command: "node --check app.js" });',
                'return { exitCode: check.exitCode };',
              ].join('\n'),
            },
          }),
        );
        return;
      }
      response.end(streamed('Fixed app.js and verified with node --check app.js; passes.'));
      return;
    }

    response.end(streamed('Fallback.'));
  });

  const capture = createContextCapture('cm-ev-capture');
  const core = await openCore(root, { env: server.env(), extra: [capture.module] });
  try {
    const conversationId = await core.root();
    await core.conversations.update({ action: 'project', conversationId, cwd: project });

    const req = SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId,
      requestId: randomUUID(),
      message: 'FIX_AND_VERIFY_CM: fix app.js and verify with `node --check app.js`.',
    });
    await core.conversations.submit(req);
    const snap = await settled(core, conversationId);
    assert.equal(snap.turns[0]?.status, 'answered');

    // Changes module tracked nested edit on app.js
    const changesList = await core.changes.list({ conversationId });
    assert.ok(
      changesList.turns.some(t => t.files.some(f => f.displayPath === 'app.js')),
      'changes module must track nested edit inside codemode',
    );

    // M7 TurnEvidenceDoc recorded nested edit & passing verification once with zero gaps
    const native = await capture.context.use('conversations').resolve(conversationId);
    const evDoc = await capture.context.harness().snapshot(TurnEvidenceDoc, native.id, BACKGROUND_CONTEXT);
    const turnEv = evDoc?.turns.find(t => t.requestId === req.requestId);
    assert.ok(turnEv, 'TurnEvidenceDoc must record completion evidence for the turn');
    assert.equal(turnEv.filesEdited.length, 1);
    assert.equal(turnEv.filesEdited[0]!.displayPath, 'app.js');
    assert.equal(turnEv.filesEdited[0]!.callId, 'cm-ev-1/c1');
    assert.equal(turnEv.verifications.length, 1);
    assert.equal(turnEv.verifications[0]!.command, 'node --check app.js');
    assert.equal(turnEv.verifications[0]!.exitStatus, 'passed');
    assert.equal(turnEv.staleVerification, false);
    assert.deepEqual(turnEv.gaps, []);

    // Pure unit assertions on extractTurnCompletionEvidence:
    // 1. Stale verification (verify -> nested edit in same codemode script)
    const staleEntries: EntryRecord[] = [
      {
        id: 1,
        kind: 'pi.user',
        model: [
          {
            role: 'user',
            content: 'Fix app.js and verify with `node --check app.js`.',
            timestamp: 1,
          } as UserMessage,
        ],
      } as unknown as EntryRecord,
      {
        id: 2,
        kind: 'pi.assistant',
        model: [
          {
            role: 'assistant',
            content: [{ type: 'toolCall', id: 'cm-stale', name: 'codemode', arguments: { code: '...' } }],
            stopReason: 'toolUse',
            timestamp: 2,
          } as unknown as AssistantMessage,
        ],
      } as unknown as EntryRecord,
      {
        id: 3,
        kind: 'pi.tool-result',
        model: [
          {
            role: 'toolResult',
            toolCallId: 'cm-stale',
            toolName: 'codemode',
            content: [{ type: 'text', text: 'Script completed' }],
            isError: false,
            timestamp: 3,
            details: {
              calls: [],
              nestedEvidence: [
                {
                  nestedCallId: 'cm-stale/c1',
                  toolName: 'bash',
                  arguments: { command: 'node --check app.js' },
                  isError: false,
                  exitCode: 0,
                  outputSnippet: '',
                  timestamp: 3,
                  startSeq: 1,
                  endSeq: 2,
                },
                {
                  nestedCallId: 'cm-stale/c2',
                  toolName: 'edit',
                  arguments: { path: 'app.js' },
                  isError: false,
                  exitCode: null,
                  outputSnippet: 'ok',
                  timestamp: 4,
                  startSeq: 3,
                  endSeq: 4,
                },
              ],
            },
          } as unknown as ToolResultMessage,
        ],
      } as unknown as EntryRecord,
    ];
    const staleOut = extractTurnCompletionEvidence({
      requestId: 'req-stale',
      ownerMessage: 'Fix app.js and verify with `node --check app.js`.',
      entries: staleEntries,
      candidateAnswerText: 'Fixed app.js and verified.',
      lastAnswerEntryId: 4,
      now: 10,
    }).evidence;
    assert.equal(staleOut.filesEdited.length, 1);
    assert.equal(staleOut.verifications.length, 1);
    assert.equal(staleOut.staleVerification, true);
    assert.deepEqual(staleOut.gaps, ['stale_verification']);

    // 2. Replay deduplication: duplicated nestedCallId must be counted strictly once
    const dupEntries: EntryRecord[] = [
      staleEntries[0]!,
      {
        id: 2,
        kind: 'pi.assistant',
        model: [
          {
            role: 'assistant',
            content: [{ type: 'toolCall', id: 'cm-dup', name: 'codemode', arguments: { code: '...' } }],
            stopReason: 'toolUse',
            timestamp: 2,
          } as unknown as AssistantMessage,
        ],
      } as unknown as EntryRecord,
      {
        id: 3,
        kind: 'pi.tool-result',
        model: [
          {
            role: 'toolResult',
            toolCallId: 'cm-dup',
            toolName: 'codemode',
            content: [{ type: 'text', text: 'Script completed' }],
            isError: false,
            timestamp: 3,
            details: {
              calls: [],
              nestedEvidence: [
                {
                  nestedCallId: 'cm-dup/c1',
                  toolName: 'edit',
                  arguments: { path: 'app.js' },
                  isError: false,
                  exitCode: null,
                  outputSnippet: 'ok',
                  timestamp: 3,
                  startSeq: 1,
                  endSeq: 2,
                },
                {
                  nestedCallId: 'cm-dup/c1',
                  toolName: 'edit',
                  arguments: { path: 'app.js' },
                  isError: false,
                  exitCode: null,
                  outputSnippet: 'ok',
                  timestamp: 3,
                  startSeq: 1,
                  endSeq: 2,
                },
                {
                  nestedCallId: 'cm-dup/c2',
                  toolName: 'bash',
                  arguments: { command: 'node --check app.js' },
                  isError: false,
                  exitCode: 0,
                  outputSnippet: '',
                  timestamp: 4,
                  startSeq: 3,
                  endSeq: 4,
                },
                {
                  nestedCallId: 'cm-dup/c2',
                  toolName: 'bash',
                  arguments: { command: 'node --check app.js' },
                  isError: false,
                  exitCode: 0,
                  outputSnippet: '',
                  timestamp: 4,
                  startSeq: 3,
                  endSeq: 4,
                },
              ],
            },
          } as unknown as ToolResultMessage,
        ],
      } as unknown as EntryRecord,
    ];
    const dupOut = extractTurnCompletionEvidence({
      requestId: 'req-dup',
      ownerMessage: 'Fix app.js and verify with `node --check app.js`.',
      entries: dupEntries,
      candidateAnswerText: 'Fixed app.js and verified.',
      lastAnswerEntryId: 4,
      now: 10,
    }).evidence;
    assert.equal(dupOut.filesEdited.length, 1, 'replayed nested edit must be counted once');
    assert.equal(dupOut.verifications.length, 1, 'replayed nested verification must be counted once');
    assert.equal(dupOut.staleVerification, false);
    assert.deepEqual(dupOut.gaps, []);
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('M5: nested call replay after restart establishes interruption boundary and recovers both calls without double-counting', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-codemode-replay-'));
  const project = join(root, 'project');
  await mkdir(project, { recursive: true });
  await writeFile(join(project, 'target.js'), 'export const n = 1;\n', 'utf8');

  // Script runs edit (c1), then bash (c2) which writes `bashStartedFile` and waits on `gateFile`.
  // Waiting for `bashStartedFile` guarantees c1 has durably committed AND c2 has started executing
  // before core1 closes. On reopen, c1 is replayed from durable state (never re-executed) and c2
  // settles as interrupted (unsafe tool), with BOTH recorded in nestedEvidence.
  const bashStartedFile = join(root, 'bash-started.flag');
  const gateFile = join(root, 'release-bash.flag');
  const scriptCode = [
    'await tools.apply_patch({ patch: "*** Begin Patch\\n*** Update File: target.js\\n@@\\n-export const n = 1;\\n+export const n = 2;\\n*** End Patch" });',
    `try { const res = await tools.bash({ command: ${JSON.stringify(`printf started > "${bashStartedFile}"; while [ ! -f "${gateFile}" ]; do sleep 0.05; done; node --check target.js`)} }); return { exitCode: res.exitCode }; } catch (e) { return { interrupted: String(e) }; }`,
  ].join('\n');

  const server = await gateway((body: Body, response) => {
    const tools = toolMsgsAfterLastUser(body);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (tools.length === 0) {
      response.end(
        toolCalls({
          id: 'cm-replay-1',
          name: 'codemode',
          arguments: { code: scriptCode },
        }),
      );
      return;
    }
    response.end(streamed('Replayed script finished.'));
  });

  let core1: TestCore | undefined;
  let core2: TestCore | undefined;
  try {
    core1 = await openCore(root, { env: server.env() });
    const conversationId = await core1.root();
    await core1.conversations.update({ action: 'project', conversationId, cwd: project });

    const req = SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId,
      requestId: randomUUID(),
      message: 'Fix target.js and verify with `node --check target.js`.',
    });
    await core1.conversations.submit(req);

    // Deterministically wait until c2 (bash) has ACTUALLY started (meaning c1 edit already settled
    // durably and the VM delivered c1's result before issuing c2).
    for (let i = 0; i < 200; i++) {
      const started = await readFile(bashStartedFile, 'utf8').catch(() => '');
      if (started === 'started') break;
      await new Promise(r => setTimeout(r, 25));
    }
    assert.equal(
      await readFile(bashStartedFile, 'utf8'),
      'started',
      'c2 bash must have started before interruption',
    );
    assert.equal(await readFile(join(project, 'target.js'), 'utf8'), 'export const n = 2;\n');

    // Close core1 while c2 is mid-flight -> interrupts c2 while c1 is already durable.
    await core1.close();
    core1 = undefined;

    // Release gateFile and reopen core2 on same storage.
    await writeFile(gateFile, 'go', 'utf8');
    await chmod(gateFile, 0o600);
    const capture2 = createContextCapture('cm-replay-cap-2');
    core2 = await openCore(root, { env: server.env(), extra: [capture2.module] });
    await settled(core2, conversationId);
    const entries = await durableEntries(capture2, conversationId);
    const cmMsg = entries
      .flatMap(e => e.model ?? [])
      .find((m): m is ToolResultMessage => m.role === 'toolResult' && m.toolCallId === 'cm-replay-1');
    assert.ok(cmMsg, 'codemode tool result must exist after replay');
    const details = cmMsg.details as {
      nestedEvidence?: Array<{
        nestedCallId: string;
        toolName: string;
        isError: boolean;
        startSeq?: number;
        endSeq?: number;
      }>;
    };
    const ev = details.nestedEvidence ?? [];
    const editEntries = ev.filter(item => item.toolName === 'apply_patch');
    const bashEntries = ev.filter(item => item.toolName === 'bash');
    assert.equal(
      editEntries.length,
      1,
      `c1 edit must be recovered once after restart, got: ${JSON.stringify(ev)}`,
    );
    assert.equal(editEntries[0]!.nestedCallId, 'cm-replay-1/c1');
    assert.equal(editEntries[0]!.isError, false);
    assert.equal(
      bashEntries.length,
      1,
      `c2 bash must also be recorded after interruption, got: ${JSON.stringify(ev)}`,
    );
    assert.equal(bashEntries[0]!.nestedCallId, 'cm-replay-1/c2');
    assert.equal(bashEntries[0]!.isError, true, 'interrupted unsafe bash call must settle as error');
    assert.ok(
      typeof editEntries[0]!.endSeq === 'number' &&
        typeof bashEntries[0]!.startSeq === 'number' &&
        editEntries[0]!.endSeq! < bashEntries[0]!.startSeq!,
      `durable ordering must preserve c1.endSeq < c2.startSeq across restart: ${JSON.stringify(ev)}`,
    );

    // Side-effect count on disk: edit ran strictly once (n = 2, not re-run or errored).
    assert.equal(await readFile(join(project, 'target.js'), 'utf8'), 'export const n = 2;\n');

    // Verify M7 evidence counts the replayed edit once and does NOT treat interrupted bash as passing verification.
    const extracted = extractTurnCompletionEvidence({
      requestId: req.requestId,
      ownerMessage: req.message,
      entries,
      candidateAnswerText: 'Fixed target.js.',
      lastAnswerEntryId: null,
      now: Date.now(),
    }).evidence;
    assert.equal(extracted.filesEdited.length, 1, 'replayed edit must be counted once in M7 evidence');
    assert.equal(
      extracted.lastPassingVerificationEntryId,
      null,
      'interrupted bash must not pass verification',
    );
  } finally {
    await core1?.close().catch(() => {});
    await core2?.close().catch(() => {});
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('H2: concurrent conversations sharing identical provider call IDs never cross-contaminate nested evidence, and reused call IDs in later rounds are not dropped', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-codemode-h2-'));
  const workDir = join(root, 'work');
  await mkdir(workDir, { recursive: true });
  await writeFile(join(workDir, 'conv1.txt'), 'init1\n', 'utf8');
  await writeFile(join(workDir, 'conv2.txt'), 'init2\n', 'utf8');

  const conv1Path = join(workDir, 'conv1.txt');
  const conv2Path = join(workDir, 'conv2.txt');
  const gateConv1 = join(root, 'gate-c1.flag');

  const server = await gateway((body: Body, response) => {
    const prompt = lastUserText(body);
    const tools = toolMsgsAfterLastUser(body);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });

    if (prompt.includes('CONV_ONE')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'cm-shared-id',
            name: 'codemode',
            arguments: {
              code: [
                `await tools.apply_patch({ patch: "*** Begin Patch\\n*** Update File: " + ${JSON.stringify(conv1Path)} + "\\n@@\\n-init1\\n+one\\n*** End Patch" });`,
                `await tools.bash({ command: ${JSON.stringify(`while [ ! -f "${gateConv1}" ]; do sleep 0.02; done; echo done`)} });`,
                'return "c1-done";',
              ].join('\n'),
            },
          }),
        );
        return;
      }
      response.end(streamed('Conv 1 done.'));
      return;
    }

    if (prompt.includes('CONV_TWO')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'cm-shared-id',
            name: 'codemode',
            arguments: {
              code: [
                `await tools.apply_patch({ patch: "*** Begin Patch\\n*** Update File: " + ${JSON.stringify(conv2Path)} + "\\n@@\\n-init2\\n+two\\n*** End Patch" });`,
                `await tools.apply_patch({ patch: "*** Begin Patch\\n*** Add File: " + ${JSON.stringify(gateConv1)} + "\\n+go\\n*** End Patch" });`,
                'return "c2-done";',
              ].join('\n'),
            },
          }),
        );
        return;
      }
      response.end(streamed('Conv 2 done.'));
      return;
    }

    // Reused provider call ID in two consecutive assistant rounds of the SAME turn
    if (prompt.includes('REUSED_ROUNDS')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'cm-reused-id',
            name: 'codemode',
            arguments: {
              code: `await tools.apply_patch({ patch: "*** Begin Patch\\n*** Add File: " + ${JSON.stringify(join(workDir, 'round1.txt'))} + "\\n+r1\\n*** End Patch" }); return "r1";`,
            },
          }),
        );
        return;
      }
      if (tools.length === 1) {
        response.end(
          toolCalls({
            id: 'cm-reused-id',
            name: 'codemode',
            arguments: {
              code: `await tools.apply_patch({ patch: "*** Begin Patch\\n*** Add File: " + ${JSON.stringify(join(workDir, 'round2.txt'))} + "\\n+r2\\n*** End Patch" }); return "r2";`,
            },
          }),
        );
        return;
      }
      response.end(streamed('Both rounds edited.'));
      return;
    }

    response.end(streamed('ok'));
  });

  const capture = createContextCapture('cm-h2-cap');
  const core = await openCore(root, { env: server.env(), extra: [capture.module] });
  try {
    const conv1 = randomUUID();
    const conv2 = randomUUID();
    await core.conversations.create({ conversationId: conv1 });
    await core.conversations.create({ conversationId: conv2 });
    await core.conversations.update({ action: 'project', conversationId: conv1, cwd: workDir });
    await core.conversations.update({ action: 'project', conversationId: conv2, cwd: workDir });

    await Promise.all([submit(core, conv1, 'CONV_ONE'), submit(core, conv2, 'CONV_TWO')]);
    await Promise.all([settled(core, conv1), settled(core, conv2)]);

    const entries1 = await durableEntries(capture, conv1);
    const entries2 = await durableEntries(capture, conv2);
    const cm1 = entries1
      .flatMap(e => e.model ?? [])
      .find((m): m is ToolResultMessage => m.role === 'toolResult' && m.toolCallId === 'cm-shared-id');
    const cm2 = entries2
      .flatMap(e => e.model ?? [])
      .find((m): m is ToolResultMessage => m.role === 'toolResult' && m.toolCallId === 'cm-shared-id');
    assert.ok(cm1 && cm2);

    const ev1 =
      (cm1.details as { nestedEvidence?: Array<{ arguments: Record<string, string> }> })?.nestedEvidence ??
      [];
    const ev2 =
      (cm2.details as { nestedEvidence?: Array<{ arguments: Record<string, string> }> })?.nestedEvidence ??
      [];
    assert.ok(ev1.some(e => (e.arguments.path ?? '').includes('conv1.txt')));
    assert.ok(
      !ev1.some(e => (e.arguments.path ?? '').includes('conv2.txt')),
      'conv1 must never see conv2 evidence',
    );
    assert.ok(ev2.some(e => (e.arguments.path ?? '').includes('conv2.txt')));
    assert.ok(
      !ev2.some(e => (e.arguments.path ?? '').includes('conv1.txt')),
      'conv2 must never see conv1 evidence',
    );

    // Reused provider call ID across two assistant rounds in one turn
    const conv3 = randomUUID();
    await core.conversations.create({ conversationId: conv3 });
    await core.conversations.update({ action: 'project', conversationId: conv3, cwd: workDir });
    const req3 = SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: conv3,
      requestId: randomUUID(),
      message: 'REUSED_ROUNDS',
    });
    await core.conversations.submit(req3);
    await settled(core, conv3);
    const entries3 = await durableEntries(capture, conv3);
    const extracted3 = extractTurnCompletionEvidence({
      requestId: req3.requestId,
      ownerMessage: req3.message,
      entries: entries3,
      candidateAnswerText: 'Both rounds edited.',
      lastAnswerEntryId: null,
      now: Date.now(),
    }).evidence;
    assert.equal(
      extracted3.filesEdited.length,
      2,
      'reused provider callId across rounds must keep both edits',
    );
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('H3 + H5 live: concurrent overlapping verification is stale and thrown script retains completed nested edits', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-codemode-h3-h5-live-'));
  const workDir = join(root, 'work');
  await mkdir(workDir, { recursive: true });
  await writeFile(join(workDir, 'live.js'), 'export const v = 1;\n', 'utf8');

  const server = await gateway((body: Body, response) => {
    const prompt = lastUserText(body);
    const tools = toolMsgsAfterLastUser(body);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });

    if (prompt.includes('LIVE_FAIL_AFTER_EDIT')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'cm-fail-edit',
            name: 'codemode',
            arguments: {
              code: [
                'await tools.apply_patch({ patch: "*** Begin Patch\\n*** Update File: live.js\\n@@\\n-export const v = 1;\\n+export const v = 2;\\n*** End Patch" });',
                'throw new Error("script crashed after edit");',
              ].join('\n'),
            },
          }),
        );
        return;
      }
      response.end(streamed('Edited live.js before error.'));
      return;
    }

    if (prompt.includes('LIVE_CONCURRENT_STALE')) {
      if (tools.length === 0) {
        // Launch bash verification first, await an intermediate read so verification is guaranteed
        // to have started (startSeq recorded) before edit begins/finishes, then await both.
        response.end(
          toolCalls({
            id: 'cm-concurrent',
            name: 'codemode',
            arguments: {
              code: [
                'const verifyP = tools.bash({ command: "node --check live.js" });',
                'await tools.read({ path: "live.js" });',
                'const editP = tools.apply_patch({ patch: "*** Begin Patch\\n*** Update File: live.js\\n@@\\n-export const v = 2;\\n+export const v = 3;\\n*** End Patch" });',
                'await Promise.all([verifyP, editP]);',
                'return "done";',
              ].join('\n'),
            },
          }),
        );
        return;
      }
      response.end(streamed('Fixed and verified live.js.'));
      return;
    }

    response.end(streamed('ok'));
  });

  const capture = createContextCapture('cm-h3-h5-live-cap');
  const core = await openCore(root, { env: server.env(), extra: [capture.module] });
  try {
    const conv1 = randomUUID();
    await core.conversations.create({ conversationId: conv1 });
    await core.conversations.update({ action: 'project', conversationId: conv1, cwd: workDir });
    const req1 = SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: conv1,
      requestId: randomUUID(),
      message: 'LIVE_FAIL_AFTER_EDIT: fix live.js',
    });
    await core.conversations.submit(req1);
    await settled(core, conv1);

    const entries1 = await durableEntries(capture, conv1);
    const failMsg = entries1
      .flatMap(e => e.model ?? [])
      .find((m): m is ToolResultMessage => m.role === 'toolResult' && m.toolCallId === 'cm-fail-edit');
    assert.ok(failMsg && failMsg.isError === true);
    const ev1 = extractTurnCompletionEvidence({
      requestId: req1.requestId,
      ownerMessage: req1.message,
      entries: entries1,
      candidateAnswerText: 'Fixed live.js.',
      lastAnswerEntryId: null,
      now: Date.now(),
    }).evidence;
    assert.equal(
      ev1.filesEdited.length,
      1,
      'completed edit before script throw must be preserved in M7 evidence',
    );

    const conv2 = randomUUID();
    await core.conversations.create({ conversationId: conv2 });
    await core.conversations.update({ action: 'project', conversationId: conv2, cwd: workDir });
    const req2 = SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: conv2,
      requestId: randomUUID(),
      message: 'LIVE_CONCURRENT_STALE: fix live.js and verify with `node --check live.js`.',
    });
    await core.conversations.submit(req2);
    await settled(core, conv2);

    const entries2 = await durableEntries(capture, conv2);
    const ev2 = extractTurnCompletionEvidence({
      requestId: req2.requestId,
      ownerMessage: req2.message,
      entries: entries2,
      candidateAnswerText: 'Fixed and verified live.js.',
      lastAnswerEntryId: null,
      now: Date.now(),
    }).evidence;
    assert.equal(ev2.filesEdited.length, 1);
    assert.equal(
      ev2.staleVerification,
      true,
      `concurrently launched verification overlapping edit must be stale: ${JSON.stringify({
        verifications: ev2.verifications,
        filesEdited: ev2.filesEdited,
        gaps: ev2.gaps,
        cmDetails: entries2
          .flatMap(e => e.model ?? [])
          .find((m): m is ToolResultMessage => m.role === 'toolResult' && m.toolCallId === 'cm-concurrent')
          ?.details,
      })}`,
    );
    assert.deepEqual(ev2.gaps, ['stale_verification']);
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
