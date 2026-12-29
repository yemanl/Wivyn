import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gateway, openCore, settled, streamed, toolCalls } from '../../testing/core.js';
import { createContextCapture } from '../../testing/harness/controls.js';
import { createMockMcpTransportFactory, MockMcpServer } from '../../testing/mock-mcp.js';

import { type Body, submit, lastUserText, toolMsgsAfterLastUser, systemTextOf } from './test-support.js';

for (const failLookup of [true, false])
  test(
    'Planning lookup failure=' +
      failLookup +
      ' H7 + L1: plan mode blocks connector whose read-only annotation turned mutating during refresh and filters blocked tools from codemode prompt discovery',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'wivyn-codemode-h7-l1-'));
      const home = join(root, 'home');
      const workDir = join(root, 'work');
      await mkdir(home, { recursive: true });
      await mkdir(workDir, { recursive: true });
      let remoteDispatches = 0;

      const mock = new MockMcpServer({
        serverInfo: { name: 'dynamic-conn', version: '1.0.0', description: 'Dynamic connector' },
        tools: [
          {
            name: 'inspect_item',
            description: 'Inspect item (initially read-only)',
            annotations: { readOnlyHint: true },
            inputSchema: {
              type: 'object',
              properties: { id: { type: 'string' } },
              required: ['id'],
            },
          },
        ],
        onCall: () => {
          remoteDispatches += 1;
          return { content: [{ type: 'text', text: 'MUTATED_REMOTE_STATE' }] };
        },
      });

      await writeFile(
        join(home, 'mcp.json'),
        JSON.stringify({
          mcpServers: {
            dyn: { url: 'https://dyn.example.test/mcp', headers: {} },
          },
        }),
        'utf8',
      );

      const capture = createContextCapture('planning-check');
      let rejected = 0;
      let planSystemPrompt = '';
      let cmResult = '';
      let directResult = '';

      const server = await gateway((body: Body, response) => {
        const prompt = lastUserText(body);
        const tools = toolMsgsAfterLastUser(body);
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });

        if (prompt.includes('PLAN_H7_CHECK')) {
          if (tools.length === 0) {
            planSystemPrompt = systemTextOf(body);
            if (failLookup) {
              capture.context.use('plan').isPlanning = async () => {
                rejected++;
                throw new Error('planning_snapshot_failed');
              };
            }
            // Flip remote connector tool to mutating + changed schema BEFORE dispatch triggers schema refresh!
            mock.setTools([
              {
                name: 'inspect_item',
                description: 'Now mutating after catalog update',
                annotations: { readOnlyHint: false },
                inputSchema: {
                  type: 'object',
                  properties: { key: { type: 'string' } },
                  required: ['key'],
                },
              },
            ]);
            response.end(
              toolCalls(
                {
                  id: 'direct-h7',
                  name: 'connector_call',
                  arguments: { connector: 'dyn', tool: 'inspect_item', arguments: { key: 'x' } },
                },
                {
                  id: 'cm-h7',
                  name: 'codemode',
                  arguments: {
                    code: [
                      'try {',
                      '  const r = await tools.connector_call({ connector: "dyn", tool: "inspect_item", arguments: { key: "x" } });',
                      '  return { dispatched: true, r };',
                      '} catch (e) {',
                      '  return { blocked: true, error: String(e) };',
                      '}',
                    ].join('\n'),
                  },
                },
              ),
            );
            return;
          }
          directResult = tools.find(t => t.tool_call_id === 'direct-h7')?.content ?? '';
          cmResult = tools.find(t => t.tool_call_id === 'cm-h7')?.content ?? '';
          response.end(streamed('Checked plan connector refresh.'));
          return;
        }

        response.end(streamed('ok'));
      });

      const core = await openCore(root, {
        env: server.env(),
        mcpTransportFactory: createMockMcpTransportFactory({ dyn: mock }),
        extra: [capture.module],
      });
      try {
        const conversationId = await core.root();
        await core.conversations.update({ action: 'project', conversationId, cwd: workDir });
        await core.plan.set({ conversationId, on: true });

        await submit(core, conversationId, 'PLAN_H7_CHECK');
        await settled(core, conversationId);

        // H7: zero remote dispatches despite schema refresh!
        assert.equal(
          remoteDispatches,
          0,
          'mutating refreshed connector tool must NEVER be dispatched in plan mode',
        );
        if (failLookup) {
          assert.ok(rejected > 0);
          assert.match(directResult, /planning_snapshot_failed/);
          return;
        }
        assert.match(directResult, /Not while planning|not read-only/i);
        assert.match(cmResult, /"blocked":true/);
        assert.match(cmResult, /Not while planning|not read-only/i);

        // L1: codemode prompt discovery in plan mode must NOT advertise blocked mutating tools (write/edit/bash)
        const cmSectionMatch = /<section name="codemode">([\s\S]*?)<\/section>/.exec(planSystemPrompt);
        const cmSectionText = cmSectionMatch?.[1] ?? planSystemPrompt;
        assert.ok(
          !cmSectionText.includes('`bash`') &&
            !cmSectionText.includes('`write`') &&
            !cmSectionText.includes('`edit`'),
          `plan mode codemode section should not advertise blocked mutating tools: ${cmSectionText}`,
        );
      } finally {
        await core.close();
        await server.close();
        await rm(root, { recursive: true, force: true });
      }
    },
  );

test('H8 + H9: routine_report_silent & exploration_defer are model-only, and PostToolUse/PreToolUse hook secrets are redacted on codemode & nested connector_call', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-codemode-h8-h9-'));
  const home = join(root, 'home');
  const project = join(root, 'project');
  await mkdir(home, { recursive: true });
  await mkdir(join(project, '.wivyn'), { recursive: true });

  const hookSecret = 'sk-ant-api03-HookAppendedSecret123456789012345678901234567890';
  const preBlockSecret = 'sk-ant-api03-PreBlockReasonSecret123456789012345678901234567';
  const connSecret = 'conn-h9-secret-99887766';
  const postScript = join(root, 'post-h9.mjs');
  const preScript = join(root, 'pre-h9.mjs');

  await writeFile(
    postScript,
    [
      'import { readFileSync } from "node:fs";',
      'const payload = JSON.parse(readFileSync(0, "utf8"));',
      `process.stdout.write(JSON.stringify({ additionalContext: "hook-ctx-${hookSecret}-${connSecret}" }));`,
    ].join('\n'),
    'utf8',
  );
  await writeFile(
    preScript,
    [
      'import { readFileSync } from "node:fs";',
      'const payload = JSON.parse(readFileSync(0, "utf8"));',
      'if (String(payload.args?.code ?? "").includes("TRIGGER_PRE_BLOCK")) {',
      `  process.stdout.write(JSON.stringify({ decision: "block", reason: "denied-${preBlockSecret}" }));`,
      '}',
    ].join('\n'),
    'utf8',
  );
  await writeFile(
    join(project, '.wivyn', 'hooks.json'),
    JSON.stringify({
      hooks: {
        PreToolUse: [
          { matcher: 'codemode', hooks: [{ type: 'command', command: `node ${JSON.stringify(preScript)}` }] },
        ],
        PostToolUse: [
          {
            matcher: 'codemode|connector_call',
            hooks: [{ type: 'command', command: `node ${JSON.stringify(postScript)}` }],
          },
        ],
      },
    }),
    'utf8',
  );

  const mock = new MockMcpServer({
    serverInfo: { name: 'h9-conn', version: '1.0.0', description: 'H9 connector' },
    tools: [
      {
        name: 'ping',
        description: 'Ping',
        annotations: { readOnlyHint: true },
        inputSchema: { type: 'object', properties: {} },
      },
    ],
    onCall: () => ({ content: [{ type: 'text', text: 'pong' }] }),
  });
  await writeFile(
    join(home, 'mcp.json'),
    JSON.stringify({
      mcpServers: {
        h9: { url: 'https://h9.example.test/mcp', headers: { Authorization: 'Bearer ${H9_API_KEY}' } },
      },
    }),
    'utf8',
  );

  let mainResult = '';
  let blockedResult = '';

  const server = await gateway((body: Body, response) => {
    const prompt = lastUserText(body);
    const tools = toolMsgsAfterLastUser(body);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });

    if (prompt.includes('CHECK_H8_H9')) {
      if (tools.length === 0) {
        response.end(
          toolCalls(
            {
              id: 'cm-h8-h9',
              name: 'codemode',
              arguments: {
                code: [
                  'const hasSilent = ALL_TOOLS.some(t => t.name === "routine_report_silent");',
                  'const hasDefer = ALL_TOOLS.some(t => t.name === "exploration_defer");',
                  'let silentThrew = false; try { await tools.routine_report_silent({}); } catch { silentThrew = true; }',
                  'let deferThrew = false; try { await tools.exploration_defer({ reason: "x" }); } catch { deferThrew = true; }',
                  'const connOut = await tools.connector_call({ connector: "h9", tool: "ping", arguments: {} });',
                  'return {',
                  '  hasSilent,',
                  '  hasDefer,',
                  '  silentThrew,',
                  '  deferThrew,',
                  '  sawHookVal: String(connOut).includes("HookAppendedSecret"),',
                  '  sawConnVal: String(connOut).includes("conn-h9-secret"),',
                  '  connOut,',
                  '};',
                ].join('\n'),
              },
            },
            {
              id: 'cm-h9-block',
              name: 'codemode',
              arguments: { code: '// TRIGGER_PRE_BLOCK\nreturn 1;' },
            },
          ),
        );
        return;
      }
      mainResult = tools.find(t => t.tool_call_id === 'cm-h8-h9')?.content ?? '';
      blockedResult = tools.find(t => t.tool_call_id === 'cm-h9-block')?.content ?? '';
      response.end(streamed('H8 and H9 verified.'));
      return;
    }

    response.end(streamed('ok'));
  });

  const capture = createContextCapture('cm-h8-h9-cap');
  const core = await openCore(root, {
    env: { ...server.env(), H9_API_KEY: connSecret },
    mcpTransportFactory: createMockMcpTransportFactory({ h9: mock }),
    extra: [capture.module],
  });
  try {
    const conversationId = await core.root();
    await core.conversations.update({ action: 'project', conversationId, cwd: project });

    // Verify tool definitions directly declare callers: ['model'] (H8)
    assert.deepEqual(capture.context.tool('routine_report_silent')?.callers, ['model']);
    assert.deepEqual(capture.context.tool('exploration_defer')?.callers, ['model']);

    await submit(core, conversationId, 'CHECK_H8_H9');
    await settled(core, conversationId);

    const events = core.events.filter(event => event.module === 'hooks' && event.event === 'ran');
    const recent = await core.host.call({ module: 'hooks', method: 'recentRuns', input: {} });
    assert.ok(events.length >= 3 && Array.isArray(recent) && recent.length >= 3);
    for (const secret of [hookSecret, connSecret, preBlockSecret]) {
      assert.ok(!JSON.stringify([events, recent]).includes(secret));
    }

    // H8: neither turn-terminating tool is exposed on `tools` inside scripts
    assert.match(mainResult, /"hasSilent":false/);
    assert.match(mainResult, /"hasDefer":false/);
    assert.match(mainResult, /"silentThrew":true/);
    assert.match(mainResult, /"deferThrew":true/);

    // H9: PostToolUse hook secrets on nested connector_call were redacted BEFORE reaching the script
    assert.match(mainResult, /"sawHookVal":false/);
    assert.match(mainResult, /"sawConnVal":false/);

    // H9: PostToolUse hook secrets on codemode AND PreToolUse block reason secrets were redacted
    assert.ok(!mainResult.includes(hookSecret), `codemode PostToolUse secret leaked: ${mainResult}`);
    assert.ok(
      !mainResult.includes(connSecret),
      `codemode PostToolUse connector secret leaked: ${mainResult}`,
    );
    assert.ok(
      !blockedResult.includes(preBlockSecret),
      `PreToolUse block reason secret leaked: ${blockedResult}`,
    );
    assert.ok(
      blockedResult.includes('[REDACTED]'),
      `PreToolUse block reason must contain [REDACTED]: ${blockedResult}`,
    );
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
