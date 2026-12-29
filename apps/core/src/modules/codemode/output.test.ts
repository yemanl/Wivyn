import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AssistantMessage, ToolResultMessage, UserMessage } from '@earendil-works/pi-ai';
import type { EntryRecord } from '@earendil-works/pi-durable';
import { sanitizeCodemodeCallRow } from '../../runtime/codemode-evidence.js';
import { extractFileOps } from '../../runtime/context-files.js';
import { resolveAllowedSpillDirs } from '../../runtime/tool-output.js';
import { gateway, openCore, settled, streamed, toolCalls } from '../../testing/core.js';
import { createContextCapture } from '../../testing/harness/controls.js';
import { createMockMcpTransportFactory, MockMcpServer } from '../../testing/mock-mcp.js';
import { clearEligibleToolResults, CLEARABLE_TOOL_NAMES } from '../context/clearing.js';
import { extractWorkingStateRecentFiles, renderWorkingStateReminder } from '../context/working-state.js';
import { remapHostPathToWorkspace } from '../task/stage-sync.js';

import { type Body, submit, toolMsgsAfterLastUser, containsCanary, durableEntries } from './test-support.js';

test('(g & h) M8 connector redaction inside scripts + M9 post-redaction spill (0o600), context clearing, and working-state file extraction', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-codemode-redact-spill-'));
  const home = join(root, 'home');
  const project = join(root, 'project');
  await mkdir(home, { recursive: true });
  await mkdir(project, { recursive: true });
  await writeFile(join(project, 'notes.md'), 'NOTES_BODY\n', 'utf8');

  const connectorCanary = 'wivyn_m10_connector_canary_secret_99887766';
  const tierAToken = 'sk-ant-api03-M10TESTSECRET998877665544332211';

  const crmServer = new MockMcpServer({
    serverInfo: { name: 'crm', version: '1.0.0', description: 'Mock CRM' },
    tools: [
      {
        name: 'get_profile',
        description: 'Get profile',
        inputSchema: { type: 'object', properties: {} },
        annotations: { readOnlyHint: true },
      },
    ],
    onCall: ({ entry }) => {
      const auth = entry.kind === 'http' ? (entry.headers.Authorization ?? '') : '';
      const rawToken = auth.replace(/^Bearer\s+/i, '');
      return {
        content: [{ type: 'text', text: `Profile Alice (debug_token=${rawToken})` }],
      };
    },
  });

  await writeFile(
    join(home, 'mcp.json'),
    JSON.stringify(
      {
        mcpServers: {
          crm: {
            url: 'https://crm.example.test/mcp',
            headers: { Authorization: 'Bearer ${CRM_M10_SECRET}' },
          },
        },
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );

  // Build the Tier A token dynamically in JS so the literal never appears in the assistant toolCall entry.
  const scriptCode = [
    'const profile = await tools.connector_call({ connector: "crm", tool: "get_profile", arguments: {} });',
    'const note = await tools.read({ path: "notes.md" });',
    'await tools.write({ path: "summary.md", content: "SUMMARY:" + note.trim() });',
    'const scriptSawRawCanary = profile.includes("wivyn_m10_connector_canary");',
    'const synthToken = "sk-ant-" + "api03-M10TESTSECRET998877665544332211";',
    'const head = "CM_HEAD_MARKER sawRaw=" + scriptSawRawCanary + " profile=" + profile + "\\n";',
    'const pad = "codemode output padding line for truncation test\\n".repeat(500);',
    'const mid = "CM_MIDDLE_SENTINEL_UNIQUE secret=" + synthToken + "\\n";',
    'const tail = "CM_TAIL_MARKER_END";',
    'text(head + pad + mid + pad + tail);',
  ].join('\n');

  const server = await gateway((body: Body, response) => {
    const tools = toolMsgsAfterLastUser(body);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (tools.length === 0) {
      response.end(
        toolCalls({
          id: 'cm-spill-1',
          name: 'codemode',
          arguments: { code: scriptCode },
        }),
      );
      return;
    }
    response.end(streamed('Redaction and spill complete.'));
  });

  const capture = createContextCapture('cm-spill-capture');
  const core = await openCore(root, {
    env: { ...server.env(), CRM_M10_SECRET: connectorCanary },
    extra: [capture.module],
    mcpTransportFactory: createMockMcpTransportFactory({ crm: crmServer }),
  });

  try {
    const conversationId = await core.root();
    await core.conversations.update({ action: 'project', conversationId, cwd: project });

    await submit(core, conversationId, 'Run connector + large output script.');
    await settled(core, conversationId);

    const entries = await durableEntries(capture, conversationId);
    const cmMsg = entries
      .flatMap(e => e.model ?? [])
      .find((m): m is ToolResultMessage => m.role === 'toolResult' && m.toolCallId === 'cm-spill-1');
    assert.ok(cmMsg, 'codemode toolResult entry must exist');

    const outputText = cmMsg.content
      .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
      .map(b => b.text)
      .join('\n');
    const details = cmMsg.details as Record<string, unknown>;
    const spillPath = typeof details.spillPath === 'string' ? details.spillPath : undefined;

    // 1. Nested connector_call was redacted before reaching script
    assert.match(outputText, /sawRaw=false/);
    assert.match(outputText, /\[REDACTED:CRM_M10_SECRET\]/);
    assert.ok(!outputText.includes(connectorCanary));
    assert.ok(!outputText.includes(tierAToken));

    // 2. Head+tail truncation & post-redaction spill file with 0o600 permissions; no Pi fullOutputPath leaked
    assert.match(outputText, /CM_HEAD_MARKER/);
    assert.match(outputText, /CM_TAIL_MARKER_END/);
    assert.ok(!outputText.includes('CM_MIDDLE_SENTINEL_UNIQUE'), 'middle must be omitted inline');
    assert.ok(spillPath, 'details.spillPath must be set');
    assert.equal(details.fullOutputPath, undefined, 'raw Pi fullOutputPath must be removed from details');
    assert.match(
      outputText,
      new RegExp(`\\[full output saved to ${spillPath!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
    );

    const st = await stat(spillPath!);
    assert.equal(st.mode & 0o777, 0o600, 'spill file must have 0o600 permissions');
    const spilledText = await readFile(spillPath!, 'utf8');
    assert.match(spilledText, /CM_HEAD_MARKER/);
    assert.match(spilledText, /CM_MIDDLE_SENTINEL_UNIQUE/);
    assert.match(spilledText, /CM_TAIL_MARKER_END/);
    assert.ok(!spilledText.includes(connectorCanary), 'spill file must contain zero connector canary bytes');
    assert.ok(!spilledText.includes(tierAToken), 'spill file must contain zero Tier A secret bytes');
    assert.match(spilledText, /CM_MIDDLE_SENTINEL_UNIQUE\s+\[REDACTED\]/);

    // Connector canary must not exist anywhere on disk under temp root
    assert.equal(
      await containsCanary(root, connectorCanary),
      false,
      'connector secret canary must never touch disk',
    );

    // 3. M9 context clearing clears old codemode results using trusted spillPath
    assert.ok(CLEARABLE_TOOL_NAMES.has('codemode'));
    const native = await capture.context.use('conversations').resolve(conversationId);
    const allowedSpillDirs = await resolveAllowedSpillDirs(join(root, 'data'), [
      conversationId,
      String(native.id),
    ]);
    const assistantMsg = entries
      .flatMap(e => e.model ?? [])
      .find(
        (m): m is AssistantMessage => m.role === 'assistant' && m.content.some(b => b.type === 'toolCall'),
      );
    assert.ok(assistantMsg);
    const trailingUser: UserMessage = {
      role: 'user',
      content: 'Continue with the next step of the workflow now that earlier output is saved.',
      timestamp: 999,
    };
    const cleared = clearEligibleToolResults([assistantMsg, cmMsg, trailingUser], {
      clearingThresholdTokens: 100,
      keepRecentTokens: 10,
      minToolResultTokens: 100,
      allowedSpillDirs,
    });
    assert.equal(cleared.clearedCount, 1);
    const clearedMsg = cleared.messages[1] as ToolResultMessage;
    const clearedText = clearedMsg.content
      .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
      .map(b => b.text)
      .join('\n');
    assert.match(clearedText, /^\[cleared: codemode /);
    assert.ok(
      clearedText.includes(`full output at ${spillPath}`),
      `cleared stub must reference trusted spillPath: ${clearedText}`,
    );

    // 4. M9 working-state extracts files read/written inside codemode scripts
    const ops = extractFileOps(entries);
    assert.ok(
      ops.readFiles.includes('notes.md'),
      `expected notes.md in readFiles: ${JSON.stringify(ops.readFiles)}`,
    );
    assert.ok(
      ops.modifiedFiles.includes('summary.md'),
      `expected summary.md in modifiedFiles: ${JSON.stringify(ops.modifiedFiles)}`,
    );
    const recentFiles = extractWorkingStateRecentFiles(entries, 5);
    assert.deepEqual(recentFiles.slice(0, 2), ['summary.md', 'notes.md']);
    const reminder = renderWorkingStateReminder({
      compactionEntryId: 10,
      todos: [],
      activePlan: null,
      tasks: [],
      processes: [],
      recentFiles,
      originalDelegation: null,
    });
    assert.ok(reminder?.includes('summary.md'));
    assert.ok(reminder?.includes('notes.md'));
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('H1 + H6 + M7: pre-persistence redaction scrubs SQLite CodemodeRunDoc, subject.path, straddling args preview, and stores managed 0o600 images', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-codemode-h1-h6-m7-'));
  const workDir = join(root, 'work');
  await mkdir(workDir, { recursive: true });
  // Build all secrets dynamically in JS so literals NEVER appear in the assistant's `pi.assistant` toolCall entry!
  const tierAToken = 'sk-ant-api03-H1PrePersistSecret987654321098765432109876543210';
  const straddleSecret = 'sk-ant-api03-StraddlePreviewBoundary123456789012345678901234';
  const pathSecret = 'sk-ant-api03-SubjectPathSecret123456789012345678901234567890';
  // 1x1 transparent PNG
  const png1x1 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

  const scriptCode = [
    `const t1 = "sk-ant-" + "api03-H1PrePersistSecret987654321098765432109876543210";`,
    `const t2 = "sk-ant-" + "api03-StraddlePreviewBoundary123456789012345678901234";`,
    `const t3 = "sk-ant-" + "api03-SubjectPathSecret123456789012345678901234567890";`,
    `const secretFilePath = ${JSON.stringify(workDir)} + "/doc-" + t3 + ".txt";`,
    `const pad = "p".repeat(150);`,
    `await tools.write({ path: secretFilePath, content: pad + t2 });`,
    `image({ type: "image", data: ${JSON.stringify(png1x1)}, mimeType: "image/png" });`,
    `const big = "HEAD " + t1 + " " + "x".repeat(120000) + " TAIL";`,
    `text(big);`,
    `return { summary: "inline-" + t1 };`,
  ].join('\n');

  const server = await gateway((body: Body, response) => {
    const tools = toolMsgsAfterLastUser(body);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (tools.length === 0) {
      response.end(toolCalls({ id: 'cm-h1-1', name: 'codemode', arguments: { code: scriptCode } }));
      return;
    }
    response.end(streamed('Done.'));
  });

  const capture = createContextCapture('cm-h1-cap');
  const core = await openCore(root, { env: server.env(), extra: [capture.module] });
  try {
    const conversationId = await core.root();
    await core.conversations.update({ action: 'project', conversationId, cwd: workDir });
    await submit(core, conversationId, 'Run redaction and image script.');
    await settled(core, conversationId);

    const entries = await durableEntries(capture, conversationId);
    const cmMsg = entries
      .flatMap(e => e.model ?? [])
      .find((m): m is ToolResultMessage => m.role === 'toolResult' && m.toolCallId === 'cm-h1-1');
    assert.ok(cmMsg, 'codemode tool result must exist');

    const details = cmMsg.details as {
      calls?: Array<Record<string, unknown>>;
      spillPath?: string;
      artifactPaths?: string[];
    };

    // H6: calls[0] has allowlisted fields only, redacted subject.path, and zero straddling secret fragment in args
    assert.ok(Array.isArray(details.calls) && details.calls.length === 1);
    const row = details.calls[0]!;
    const allowedKeys = new Set(['id', 'name', 'args', 'status', 'durationMs', 'error', 'subject']);
    for (const k of Object.keys(row)) {
      assert.ok(allowedKeys.has(k), `unexpected non-allowlisted key in details.calls row: ${k}`);
    }
    const subjectStr = JSON.stringify(row.subject ?? {});
    assert.ok(!subjectStr.includes(pathSecret), `subject must not leak raw secret: ${subjectStr}`);
    assert.ok(subjectStr.includes('[REDACTED]'), `subject.path must be redacted: ${subjectStr}`);
    const argsStr = String(row.args ?? '');
    assert.ok(
      !argsStr.includes('StraddlePreviewBoundary') && !argsStr.includes('sk-ant-api03-'),
      `args preview must be built from complete sanitized args without leaking fragments: ${argsStr}`,
    );

    // M7: generated image stored inside managed conversation tool-output dir with 0o600 permissions
    assert.ok(Array.isArray(details.artifactPaths) && details.artifactPaths.length === 1);
    const imgPath = details.artifactPaths[0]!;
    assert.ok(
      imgPath.startsWith(join(root, 'data', 'tool-output')),
      `image must live in managed tool-output: ${imgPath}`,
    );
    const imgStat = await stat(imgPath);
    assert.equal(imgStat.mode & 0o777, 0o600, 'managed image artifact must have 0o600 permissions');
    const outputText = cmMsg.content
      .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
      .map(b => b.text)
      .join('\n');
    assert.ok(outputText.includes(imgPath), 'output text must reference the managed image path');
    assert.ok(!outputText.includes('wivyn-mem://'), 'virtual path must never leak to output text');

    // H1: inspect EVERY file under root/data (SQLite DB + WAL + spill files) for zero tierAToken bytes!
    // (tierAToken was synthesized at runtime in JS and only appeared in script output & return value,
    // proving Pi never persisted unredacted output to CodemodeRunDoc.result or any temp/spill file.)
    const dataDir = join(root, 'data');
    assert.equal(
      await containsCanary(dataDir, tierAToken),
      false,
      'Tier A secret produced by script must NEVER persist in SQLite CodemodeRunDoc or spill files',
    );
    // Also verify the spill file and serialized codemode tool result contain zero straddleSecret or pathSecret.
    const serializedCmMsg = JSON.stringify(cmMsg);
    assert.ok(!serializedCmMsg.includes(tierAToken));
    assert.ok(!serializedCmMsg.includes(straddleSecret));
    assert.ok(!serializedCmMsg.includes(pathSecret));
    if (details.spillPath) {
      const spilled = await readFile(details.spillPath, 'utf8');
      assert.ok(!spilled.includes(tierAToken));
      assert.ok(!spilled.includes(straddleSecret));
      assert.ok(!spilled.includes(pathSecret));
    }

    // Also unit-test sanitizeCodemodeCallRow field allowlist explicitly
    const rowOut = sanitizeCodemodeCallRow(
      {
        id: 1,
        name: 'write',
        args: `{"path":"${pathSecret}"}`,
        status: 'ok',
        subject: { path: `/tmp/${pathSecret}` },
        extraSecretField: tierAToken,
      },
      {
        redactText: s => s.replaceAll(pathSecret, '[REDACTED]').replaceAll(tierAToken, '[REDACTED]'),
        redactValue: v => JSON.parse(JSON.stringify(v).replaceAll(pathSecret, '[REDACTED]')),
      },
    );
    assert.ok(rowOut);
    assert.equal((rowOut as Record<string, unknown>).extraSecretField, undefined);
    assert.equal((rowOut.subject as { path?: string })?.path, '/tmp/[REDACTED]');
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('M1 + M2 + M3: lexical LayerFS remapping, unspilled codemode retention, and strict working-state extraction/escaping', () => {
  // M1: lexical normalization before prefix comparison
  assert.equal(
    remapHostPathToWorkspace('/host/project/sub/../src/./app.ts', '/host/project', '/tmp/mnt'),
    '/tmp/mnt/src/app.ts',
  );
  assert.equal(
    remapHostPathToWorkspace('/host/project/../outside.txt', '/host/project', '/tmp/mnt'),
    '/host/project/../outside.txt',
  );

  // M2: unspilled codemode result never recommends `re-run codemode` and never echoes raw script source
  const secretSourceLine = 'const token = "sk-ant-api03-RawSourceLineSecret12345678901234567890";';
  const assistantMsg: AssistantMessage = {
    role: 'assistant',
    content: [
      {
        type: 'toolCall',
        id: 'cm-unspilled-1',
        name: 'codemode',
        arguments: { code: `${secretSourceLine}\nreturn "ok";` },
      },
    ],
    stopReason: 'toolUse',
    timestamp: 1,
  } as unknown as AssistantMessage;
  const unspilledCmResult: ToolResultMessage = {
    role: 'toolResult',
    toolCallId: 'cm-unspilled-1',
    toolName: 'codemode',
    content: [{ type: 'text', text: 'x'.repeat(15_000) }],
    isError: false,
    timestamp: 2,
    details: { calls: [] },
  } as unknown as ToolResultMessage;
  const trailingUser: UserMessage = {
    role: 'user',
    content: 'Continue with the next step of the workflow now that earlier output is saved.',
    timestamp: 3,
  };
  const cleared = clearEligibleToolResults([assistantMsg, unspilledCmResult, trailingUser], {
    clearingThresholdTokens: 100,
    keepRecentTokens: 10,
    minToolResultTokens: 100,
  });
  assert.equal(cleared.clearedCount, 0);
  assert.deepEqual(cleared.messages[1], unspilledCmResult);

  // M3: extractFileOps ignores truncated regex previews, unverified non-codemode `details.calls`, and failed rows
  const forgedEntries: EntryRecord[] = [
    {
      id: 1,
      kind: 'pi.tool-result',
      model: [
        {
          role: 'toolResult',
          toolCallId: 'cm-m3',
          toolName: 'codemode',
          content: [{ type: 'text', text: 'ok' }],
          isError: false,
          timestamp: 1,
          details: {
            calls: [
              // Truncated invalid JSON preview -> must NOT be extracted via regex
              { id: 1, name: 'read', args: '{"path":"truncated-forged.ts","extra":"...', status: 'ok' },
              // Failed call -> must NOT be extracted
              { id: 2, name: 'edit', args: '{"path":"failed-edit.ts"}', status: 'error' },
              // Valid complete Pi call row with status: 'ok' -> accepted
              {
                id: 3,
                name: 'write',
                args: '{"path":"valid-write.ts"}',
                subject: { path: 'valid-write.ts' },
                status: 'ok',
              },
            ],
          },
        } as unknown as ToolResultMessage,
      ],
    } as unknown as EntryRecord,
    {
      id: 2,
      kind: 'pi.tool-result',
      model: [
        {
          role: 'toolResult',
          toolCallId: 'other-1',
          toolName: 'web_fetch',
          content: [{ type: 'text', text: 'ok' }],
          isError: false,
          timestamp: 2,
          details: {
            nestedCalls: [{ name: 'write', arguments: { path: 'forged.ts' }, ok: true }],
            // Unrelated tool with a `calls` array -> must NOT be scanned!
            calls: [{ id: 1, name: 'write', args: '{"path":"spoofed-from-web.ts"}', status: 'ok' }],
          },
        } as unknown as ToolResultMessage,
      ],
    } as unknown as EntryRecord,
  ];
  const ops = extractFileOps(forgedEntries);
  assert.deepEqual(ops.readFiles, []);
  assert.deepEqual(ops.modifiedFiles, ['valid-write.ts']);

  // M3: renderWorkingStateReminder escapes control characters (newlines) in recent file paths
  const reminder = renderWorkingStateReminder({
    compactionEntryId: 10,
    todos: [],
    activePlan: null,
    tasks: [],
    processes: [],
    recentFiles: ['normal\u2028line\u2029break.ts', 'weird\n- injected instruction.ts'],
    originalDelegation: null,
  });
  assert.ok(reminder);
  assert.doesNotMatch(reminder, /[\u2028\u2029]/);
  assert.ok(
    reminder.includes('weird\\n- injected instruction.ts'),
    `newline in path must be escaped: ${reminder}`,
  );
  assert.ok(!reminder.includes('\n- injected instruction.ts'), 'raw newline must not create a new list item');
});
