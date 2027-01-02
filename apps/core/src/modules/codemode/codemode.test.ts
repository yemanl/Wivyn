import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { normalizeCodemodeSourceTimeout } from '../../runtime/codemode-evidence.js';
import { gateway, openCore, settled, streamed, toolCalls } from '../../testing/core.js';

import { type Body, submit, lastUserText, toolMsgsAfterLastUser, systemTextOf } from './test-support.js';

test('normalizeCodemodeSourceTimeout applies 60s default, clamps ceiling at 300s, and separates max_output_tokens', () => {
  const plain = normalizeCodemodeSourceTimeout('return 1;');
  assert.equal(plain.source, '// @options: {"timeout_ms":60000}\nreturn 1;');
  assert.equal(plain.maxOutputTokens, undefined);

  const clamped = normalizeCodemodeSourceTimeout(
    '// @options: {"timeout_ms": 999999, "max_output_tokens": 1200}\nreturn 2;',
  );
  assert.equal(clamped.source, '// @options: {"timeout_ms":300000}\nreturn 2;');
  assert.equal(clamped.maxOutputTokens, 1200);

  const custom = normalizeCodemodeSourceTimeout('// @options: {"timeout_ms": 500}\nreturn 3;');
  assert.equal(custom.source, '// @options: {"timeout_ms":500}\nreturn 3;');

  const invalid = normalizeCodemodeSourceTimeout('// @options: not-json\nreturn 4;');
  assert.equal(invalid.source, '// @options: not-json\nreturn 4;');
});

test('(a & b) basic script execution, text/return/store/load/ALL_TOOLS/api, error surfacing, timeout, prompt guidance, and model-only tool isolation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-codemode-basic-'));
  const project = join(root, 'project');
  await mkdir(project, { recursive: true });
  await writeFile(join(project, 'alpha.txt'), 'ALPHA_VALUE\n', 'utf8');
  await writeFile(join(project, 'beta.txt'), 'BETA_VALUE\n', 'utf8');

  const capturedBodies: Body[] = [];
  const server = await gateway((body: Body, response) => {
    capturedBodies.push(body);
    const prompt = lastUserText(body);
    const tools = toolMsgsAfterLastUser(body);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });

    if (prompt.includes('TURN_BASIC')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'cm-basic-1',
            name: 'codemode',
            arguments: {
              code: [
                'const a = await tools.read({ path: "alpha.txt" });',
                'const b = await tools.read({ path: "beta.txt" });',
                'store("saved_key", { sum: 42 });',
                'store("sk-ant-api03-SensitiveKey123456789012345678901234567890", "ignored");',
                'store("[REDACTED]", "distinct");',
                'const toolNames = ALL_TOOLS.map(t => t.name);',
                'const readApi = await api("read");',
                'const hasReadApi = typeof readApi === "string" && readApi.includes("read");',
                'text("READS:" + a.trim() + "+" + b.trim());',
                'return { hasReadApi, hasRead: toolNames.includes("read"), toolNames };',
              ].join('\n'),
            },
          }),
        );
        return;
      }
      response.end(streamed('Basic script done.'));
      return;
    }

    if (prompt.includes('TURN_LOAD_AND_MODEL_ONLY')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'cm-load-2',
            name: 'codemode',
            arguments: {
              code: [
                'const loaded = load("saved_key");',
                'const key = "sk-ant-api03-SensitiveKey123456789012345678901234567890";',
                'if (load(key) !== undefined || load("[REDACTED]") !== "distinct") throw Error("key collision");',
                'store(key, undefined);',
                'store("saved_key", undefined);',
                'const forbidden = ["ask_owner", "spawn_agent", "send_message", "followup_task", "wait_agent", "interrupt_agent", "list_agents", "codemode"];',
                'const results = {};',
                'for (const name of forbidden) {',
                '  const inAll = ALL_TOOLS.some(t => t.name === name);',
                '  let callErr = null;',
                '  try {',
                '    await tools[name]({});',
                '  } catch (e) {',
                '    callErr = String(e.message || e);',
                '  }',
                '  results[name] = { inAll, callErr };',
                '}',
                'return { loaded, results };',
              ].join('\n'),
            },
          }),
        );
        return;
      }
      response.end(streamed('Load & model-only verified.'));
      return;
    }

    if (prompt.includes('TURN_ERROR')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'cm-err-3',
            name: 'codemode',
            arguments: {
              code: [
                'const a = await tools.read({ path: "alpha.txt" });',
                'if (load("saved_key") !== undefined || load("[REDACTED]") !== "distinct") throw Error("delete failed");',
                'text("PARTIAL_BEFORE_FAIL:" + a.trim());',
                'throw new Error("boom_script_failure");',
              ].join('\n'),
            },
          }),
        );
        return;
      }
      response.end(streamed('Error surfaced.'));
      return;
    }

    if (prompt.includes('TURN_TIMEOUT')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'cm-timeout-4',
            name: 'codemode',
            arguments: {
              code: '// @options: {"timeout_ms": 200}\nwhile (true) {}',
            },
          }),
        );
        return;
      }
      response.end(streamed('Timeout surfaced.'));
      return;
    }

    response.end(streamed('Fallback.'));
  });

  const core = await openCore(root, { env: server.env() });
  try {
    const conversationId = await core.root();
    await core.conversations.update({ action: 'project', conversationId, cwd: project });

    // 1. Basic execution + store + ALL_TOOLS + api() + prompt check
    await submit(core, conversationId, 'TURN_BASIC');
    await settled(core, conversationId);

    const sysPrompt = systemTextOf(capturedBodies[0]!);
    assert.match(sysPrompt, /<codemode>/);
    assert.match(sysPrompt, /multi-file loops/i);
    assert.doesNotMatch(sysPrompt, /exploration_defer/);
    assert.doesNotMatch(
      sysPrompt,
      /context budget|remaining tokens|context occupancy|wrap up early/i,
      'codemode prompt must never mention context budget or urge wrapping up early',
    );

    const basicRes = toolMsgsAfterLastUser(capturedBodies[1]!)[0]!.content;
    assert.match(basicRes, /READS:1\| ALPHA_VALUE\+1\| BETA_VALUE/);
    assert.match(basicRes, /"hasReadApi":true/);
    assert.match(basicRes, /"hasRead":true/);

    // 2. load() persistence + model-only tools unreachable
    await submit(core, conversationId, 'TURN_LOAD_AND_MODEL_ONLY');
    await settled(core, conversationId);
    const loadBody = capturedBodies.at(-1)!;
    const loadRes = toolMsgsAfterLastUser(loadBody)[0]!.content;
    assert.match(loadRes, /"loaded":\{"sum":42\}/);
    for (const forbidden of ['ask_owner', 'spawn_agent', 'send_message', 'followup_task', 'wait_agent', 'interrupt_agent', 'list_agents', 'codemode']) {
      assert.match(
        loadRes,
        new RegExp(`"${forbidden}":\\{"inAll":false,"callErr":".+?"\\}`),
        `${forbidden} must be unreachable from codemode scripts`,
      );
    }

    // 3. Script error surfacing with partial output & prior calls listed
    await submit(core, conversationId, 'TURN_ERROR');
    await settled(core, conversationId);
    const errRes = toolMsgsAfterLastUser(capturedBodies.at(-1)!)[0]!.content;
    assert.match(errRes, /Script failed/);
    assert.match(errRes, /PARTIAL_BEFORE_FAIL:.*ALPHA_VALUE/);
    assert.match(errRes, /boom_script_failure/);
    assert.match(errRes, /read \(ok\)/);
    assert.match(errRes, /not undone/i);

    // 4. Timeout enforcement
    await submit(core, conversationId, 'TURN_TIMEOUT');
    await settled(core, conversationId);
    const timeoutRes = toolMsgsAfterLastUser(capturedBodies.at(-1)!)[0]!.content;
    assert.match(timeoutRes, /Script failed/);
    assert.match(timeoutRes, /timed out/i);
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('(c) subagent runs codemode in shared workspace while enforcing child tool boundaries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-codemode-subagent-'));
  const workDir = join(root, 'work');
  await mkdir(workDir, { recursive: true });
  const infoPath = join(workDir, 'info.txt');
  await writeFile(infoPath, 'SUBAGENT_SOURCE_DATA\n', 'utf8');
  const childWritePath = join(workDir, 'general-cm-created.txt');

  let childOffered: string[] = [];
  let childScriptResult = '';

  const server = await gateway((body: Body, response) => {
    const prompt = lastUserText(body);
    const tools = toolMsgsAfterLastUser(body);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });

    if (prompt.includes('Message Type: FINAL_ANSWER')) {
      response.end(streamed('Subagent finished.'));
      return;
    }

    if (prompt.includes('CHILD_SHARED_CM')) {
      if (tools.length === 0) {
        childOffered = (body.tools ?? []).map(t => t.function.name);
        response.end(
          toolCalls({
            id: 'cm-general-1',
            name: 'codemode',
            arguments: {
              code: [
                `const data = await tools.read({ path: ${JSON.stringify(infoPath)} });`,
                `await tools.apply_patch({ patch: "*** Begin Patch\\n*** Add File: " + ${JSON.stringify(childWritePath)} + "\\n+WRITTEN_BY_GENERAL_CM\\n*** End Patch" });`,
                `const check = await tools.read({ path: ${JSON.stringify(childWritePath)} });`,
                'const blocked = {};',
                'for (const name of ["memory_write", "ask_owner", "spawn_agent", "followup_task", "interrupt_agent"]) {',
                '  try {',
                '    await tools[name]({});',
                '    blocked[name] = false;',
                '  } catch (e) {',
                '    blocked[name] = true;',
                '  }',
                '}',
                'return { readOk: data.includes("SUBAGENT_SOURCE_DATA"), check: check.trim(), blocked };',
              ].join('\n'),
            },
          }),
        );
        return;
      }
      childScriptResult = tools[0]!.content;
      response.end(streamed('Shared child done: ' + tools[0]!.content));
      return;
    }

    if (prompt.includes('PARENT_RUN_SHARED_SUBAGENT')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'task-general',
            name: 'spawn_agent',
            arguments: {
              task_name: 'shared_cm',
              message: 'CHILD_SHARED_CM',
            },
          }),
        );
        return;
      }
      if (tools.length === 1) {
        response.end(toolCalls({ id: 'wait-general', name: 'wait_agent', arguments: {} }));
        return;
      }
      response.end(streamed('Shared subagent finished.'));
      return;
    }

    response.end(streamed('Fallback.'));
  });

  const core = await openCore(root, { env: server.env() });
  try {
    const conversationId = await core.root();

    await submit(core, conversationId, 'PARENT_RUN_SHARED_SUBAGENT');
    await settled(core, conversationId);

    assert.ok(childOffered.includes('codemode'), 'subagent must be offered codemode');
    assert.ok(!childOffered.includes('ask_owner'), 'subagent must not be offered ask_owner');
    assert.ok(!childOffered.includes('spawn_agent'), 'subagent must not be offered spawn_agent');
    assert.ok(!childOffered.includes('memory_write'), 'subagent must not be offered memory_write');
    assert.match(childScriptResult, /"readOk":true/);
    assert.match(
      childScriptResult,
      /"blocked":\{"memory_write":true,"ask_owner":true,"spawn_agent":true,"followup_task":true,"interrupt_agent":true\}/,
    );
    assert.equal(
      await readFile(childWritePath, 'utf8'),
      'WRITTEN_BY_GENERAL_CM\n',
      'subagent codemode write must succeed',
    );
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('(e) PreToolUse and PostToolUse hooks fire on nested codemode calls and PreToolUse can block nested execution', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-codemode-hooks-'));
  const project = join(root, 'project');
  await mkdir(join(project, '.wivyn'), { recursive: true });
  const postLogPath = join(root, 'post-hook.log');
  const preScript = join(root, 'pre-hook.mjs');
  const postScript = join(root, 'post-hook.mjs');

  await writeFile(
    preScript,
    [
      'import { readFileSync } from "node:fs";',
      'const payload = JSON.parse(readFileSync(0, "utf8"));',
      'if (String(payload.args?.patch ?? "").includes("blocked.txt")) {',
      '  process.stdout.write(JSON.stringify({ decision: "block", reason: "denied_by_hook" }));',
      '  process.exit(0);',
      '}',
    ].join('\n'),
    'utf8',
  );
  await writeFile(
    postScript,
    [
      'import { appendFileSync, readFileSync } from "node:fs";',
      'const payload = JSON.parse(readFileSync(0, "utf8"));',
      `appendFileSync(${JSON.stringify(postLogPath)}, payload.toolName + ":" + String(payload.args?.patch ?? "") + "\\n");`,
      'process.stdout.write(JSON.stringify({ additionalContext: "POST_HOOK_TAG" }));',
    ].join('\n'),
    'utf8',
  );
  await writeFile(
    join(project, '.wivyn', 'hooks.json'),
    JSON.stringify(
      {
        hooks: {
          PreToolUse: [
            { matcher: 'Write', hooks: [{ type: 'command', command: `node ${JSON.stringify(preScript)}` }] },
          ],
          PostToolUse: [
            { matcher: 'Write', hooks: [{ type: 'command', command: `node ${JSON.stringify(postScript)}` }] },
          ],
        },
      },
      null,
      2,
    ),
    'utf8',
  );

  const bodies: Body[] = [];
  const server = await gateway((body: Body, response) => {
    bodies.push(body);
    const tools = toolMsgsAfterLastUser(body);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (tools.length === 0) {
      response.end(
        toolCalls({
          id: 'cm-hooks-1',
          name: 'codemode',
          arguments: {
            code: [
              'const okOut = await tools.apply_patch({ patch: "*** Begin Patch\\n*** Add File: allowed.txt\\n+OK\\n*** End Patch" });',
              'let blockedMsg = "";',
              'try {',
              '  await tools.apply_patch({ patch: "*** Begin Patch\\n*** Add File: blocked.txt\\n+NO\\n*** End Patch" });',
              '} catch (e) {',
              '  blockedMsg = String(e.message || e);',
              '}',
              'return { okOut, blockedMsg };',
            ].join('\n'),
          },
        }),
      );
      return;
    }
    response.end(streamed('Hooks checked.'));
  });

  const core = await openCore(root, { env: server.env() });
  try {
    const conversationId = await core.root();
    await core.conversations.update({ action: 'project', conversationId, cwd: project });

    await submit(core, conversationId, 'Run nested writes with hooks.');
    await settled(core, conversationId);

    const resText = toolMsgsAfterLastUser(bodies[1]!)[0]!.content;
    assert.match(resText, /POST_HOOK_TAG/, 'PostToolUse additionalContext must reach nested tool result');
    assert.match(resText, /denied_by_hook/, 'PreToolUse block must stop nested write');

    assert.equal(await readFile(join(project, 'allowed.txt'), 'utf8'), 'OK\n');
    await assert.rejects(stat(join(project, 'blocked.txt')), { code: 'ENOENT' });

    const postLog = await readFile(postLogPath, 'utf8');
    assert.match(postLog, /apply_patch:[\s\S]*allowed\.txt/);
    assert.doesNotMatch(postLog, /blocked\.txt/);
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('codemode tools.read() matches direct read() 1-based line numbering across offsets', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-codemode-read-align-'));
  const project = join(root, 'project');
  await mkdir(project, { recursive: true });
  await writeFile(join(project, 'lines.txt'), 'alpha\nbeta\ngamma\ndelta\n', 'utf8');

  let directReadText = '';
  let codemodeReadText = '';

  const server = await gateway((body: Body, response) => {
    const tools = toolMsgsAfterLastUser(body);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (tools.length === 0) {
      response.end(
        toolCalls(
          { id: 'direct-r', name: 'read', arguments: { path: 'lines.txt', offset: 2, limit: 2 } },
          {
            id: 'cm-r',
            name: 'codemode',
            arguments: {
              code: 'const slice = await tools.read({ path: "lines.txt", offset: 2, limit: 2 }); return { slice };',
            },
          },
        ),
      );
      return;
    }
    directReadText = tools[0]!.content;
    codemodeReadText = tools[1]!.content;
    response.end(streamed('Read alignment verified.'));
  });

  const core = await openCore(root, { env: server.env() });
  try {
    const conversationId = await core.root();
    await core.conversations.update({ action: 'project', conversationId, cwd: project });
    await submit(core, conversationId, 'Compare direct read and codemode read.');
    await settled(core, conversationId);

    const expectedSlice = '2| beta\n3| gamma';
    assert.ok(
      directReadText.includes(expectedSlice),
      `direct read must include numbered slice: ${directReadText}`,
    );
    assert.ok(
      codemodeReadText.includes(JSON.stringify(expectedSlice)),
      `codemode tools.read() must return identical numbered slice: ${codemodeReadText}`,
    );
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
