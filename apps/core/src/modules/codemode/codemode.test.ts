import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { normalizeCodemodeSourceTimeout } from '../../runtime/codemode-evidence.js';
import { gateway, openCore, settled, streamed, toolCalls } from '../../testing/core.js';
import { resolveLayerFSBinaries } from '../task/layerfs.js';
import { remapSubagentToolArgs } from '../task/helpers.js';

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
                'const forbidden = ["ask_owner", "plan_ready", "spawn_agent", "send_message", "followup_task", "wait_agent", "interrupt_agent", "list_agents", "agent_branch", "codemode"];',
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
    assert.match(sysPrompt, /looping over many files/i);
    assert.doesNotMatch(
      sysPrompt,
      /context budget|remaining tokens|context occupancy|wrap up early/i,
      'codemode prompt must never mention context budget or urge wrapping up early',
    );

    const basicRes = toolMsgsAfterLastUser(capturedBodies[1]!)[0]!.content;
    assert.match(basicRes, /READS:.*ALPHA_VALUE.*BETA_VALUE/);
    assert.match(basicRes, /"hasReadApi":true/);
    assert.match(basicRes, /"hasRead":true/);

    // 2. load() persistence + model-only tools unreachable
    await submit(core, conversationId, 'TURN_LOAD_AND_MODEL_ONLY');
    await settled(core, conversationId);
    const loadBody = capturedBodies.at(-1)!;
    const loadRes = toolMsgsAfterLastUser(loadBody)[0]!.content;
    assert.match(loadRes, /"loaded":\{"sum":42\}/);
    for (const forbidden of ['ask_owner', 'plan_ready', 'spawn_agent', 'send_message', 'followup_task', 'wait_agent', 'interrupt_agent', 'list_agents', 'agent_branch', 'codemode']) {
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

test('(c) plan mode offers codemode, allows nested reads, and blocks nested write/edit/bash', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-codemode-plan-'));
  const project = join(root, 'project');
  await mkdir(project, { recursive: true });
  await writeFile(join(project, 'readme.txt'), 'PLAN_READ_OK\n', 'utf8');

  const bodies: Body[] = [];
  const server = await gateway((body: Body, response) => {
    bodies.push(body);
    const tools = toolMsgsAfterLastUser(body);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (tools.length === 0) {
      response.end(
        toolCalls({
          id: 'cm-plan-1',
          name: 'codemode',
          arguments: {
            code: [
              'const readOut = await tools.read({ path: "readme.txt" });',
              'const attempts = {};',
              'for (const [name, args] of [',
              '  ["write", { path: "blocked.txt", content: "nope" }],',
              '  ["edit", { path: "readme.txt", oldText: "PLAN_READ_OK", newText: "HACKED" }],',
              '  ["bash", { command: "echo nope > bash-blocked.txt" }],',
              ']) {',
              '  try {',
              '    await tools[name](args);',
              '    attempts[name] = "ALLOWED";',
              '  } catch (e) {',
              '    attempts[name] = "BLOCKED:" + String(e.message || e);',
              '  }',
              '}',
              'return { readOk: readOut.includes("PLAN_READ_OK"), hidden: !ALL_TOOLS.some(t => ["write","edit","bash"].includes(t.name)), attempts };',
            ].join('\n'),
          },
        }),
      );
      return;
    }
    response.end(streamed('Plan inspection complete.'));
  });

  const core = await openCore(root, { env: server.env() });
  try {
    const conversationId = await core.root();
    await core.conversations.update({ action: 'project', conversationId, cwd: project });
    await core.plan.set({ conversationId, on: true });

    await submit(core, conversationId, 'Inspect readme in plan mode.');
    await settled(core, conversationId);

    const offered = (bodies[0]!.tools ?? []).map(t => t.function.name);
    assert.ok(offered.includes('codemode'), 'codemode must be offered during plan mode');
    assert.ok(!offered.includes('write'));
    assert.ok(!offered.includes('edit'));
    assert.ok(!offered.includes('bash'));

    const resText = toolMsgsAfterLastUser(bodies[1]!)[0]!.content;
    assert.match(resText, /"readOk":true/);
    assert.match(resText, /"hidden":true/);
    assert.match(resText, /"write":"BLOCKED:/);
    assert.match(resText, /"edit":"BLOCKED:/);
    assert.match(resText, /"bash":"BLOCKED:/);

    await assert.rejects(stat(join(project, 'blocked.txt')), { code: 'ENOENT' });
    await assert.rejects(stat(join(project, 'bash-blocked.txt')), { code: 'ENOENT' });
    assert.equal(await readFile(join(project, 'readme.txt'), 'utf8'), 'PLAN_READ_OK\n');
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('(d) explore subagent allows read-only codemode and blocks mutations; general subagent runs codemode and remaps LayerFS paths', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-codemode-subagent-'));
  const workDir = join(root, 'work');
  await mkdir(workDir, { recursive: true });
  const infoPath = join(workDir, 'info.txt');
  await writeFile(infoPath, 'SUBAGENT_SOURCE_DATA\n', 'utf8');
  const generalWritePath = join(workDir, 'general-cm-created.txt');

  let exploreOffered: string[] = [];
  let exploreScriptResult = '';
  let generalOffered: string[] = [];

  const server = await gateway((body: Body, response) => {
    const prompt = lastUserText(body);
    const tools = toolMsgsAfterLastUser(body);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });

    if (prompt.includes('Message Type: FINAL_ANSWER')) {
      response.end(streamed('Subagent finished.'));
      return;
    }
    if (prompt.includes('CHILD_EXPLORE_CM')) {
      if (tools.length === 0) {
        exploreOffered = (body.tools ?? []).map(t => t.function.name);
        response.end(
          toolCalls({
            id: 'cm-explore-1',
            name: 'codemode',
            arguments: {
              code: [
                `const data = await tools.read({ path: ${JSON.stringify(infoPath)} });`,
                'const blocked = {};',
                'for (const name of ["write", "edit", "bash", "memory_write", "spawn_agent"]) {',
                '  try {',
                `    await tools[name]({ path: ${JSON.stringify(join(workDir, 'bad.txt'))}, content: "x", command: "echo x" });`,
                '    blocked[name] = false;',
                '  } catch (e) {',
                '    blocked[name] = true;',
                '  }',
                '}',
                'return { readOk: data.includes("SUBAGENT_SOURCE_DATA"), blocked };',
              ].join('\n'),
            },
          }),
        );
        return;
      }
      exploreScriptResult = tools[0]!.content;
      response.end(streamed('Explore child done.'));
      return;
    }

    if (prompt.includes('CHILD_GENERAL_CM')) {
      if (tools.length === 0) {
        generalOffered = (body.tools ?? []).map(t => t.function.name);
        response.end(
          toolCalls({
            id: 'cm-general-1',
            name: 'codemode',
            arguments: {
              code: [
                `await tools.write({ path: ${JSON.stringify(generalWritePath)}, content: "WRITTEN_BY_GENERAL_CM\\n" });`,
                `const check = await tools.read({ path: ${JSON.stringify(generalWritePath)} });`,
                'return { check: check.trim() };',
              ].join('\n'),
            },
          }),
        );
        return;
      }
      response.end(streamed('General child done: ' + tools[0]!.content));
      return;
    }

    if (prompt.includes('PARENT_RUN_PLAN_SUBAGENT')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'task-explore',
            name: 'spawn_agent',
            arguments: {
              task_name: 'plan_cm',
              message: 'CHILD_EXPLORE_CM',
            },
          }),
        );
        return;
      }
      if (tools.length === 1) {
        response.end(toolCalls({ id: 'wait-explore', name: 'wait_agent', arguments: {} }));
        return;
      }
      response.end(streamed('Plan subagent finished.'));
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
              message: 'CHILD_GENERAL_CM',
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

    await core.plan.set({ conversationId, on: true });
    await submit(core, conversationId, 'PARENT_RUN_PLAN_SUBAGENT');
    await settled(core, conversationId);

    await core.plan.set({ conversationId, on: false });
    await submit(core, conversationId, 'PARENT_RUN_SHARED_SUBAGENT');
    await settled(core, conversationId);

    assert.ok(exploreOffered.includes('codemode'), 'explore subagent must be offered codemode');
    assert.ok(!exploreOffered.includes('write'));
    assert.ok(!exploreOffered.includes('bash'));
    assert.match(exploreScriptResult, /"readOk":true/);
    assert.match(
      exploreScriptResult,
      /"blocked":\{"write":true,"edit":true,"bash":true,"memory_write":true,"spawn_agent":true\}/,
    );
    await assert.rejects(stat(join(workDir, 'bad.txt')), { code: 'ENOENT' });

    assert.ok(generalOffered.includes('codemode'), 'general subagent must be offered codemode');
    assert.equal(
      await readFile(generalWritePath, 'utf8'),
      'WRITTEN_BY_GENERAL_CM\n',
      'general subagent codemode write must succeed',
    );

    // Verify remapSubagentToolArgs remaps nested host file paths into a LayerFS workspace mount
    const remapped = remapSubagentToolArgs(
      { path: '/host/project/src/app.ts', content: 'ok' },
      { projectCwd: '/host/project', mountPath: '/tmp/layerfs-mnt' },
    ) as { path: string; content: string };
    assert.equal(remapped.path, '/tmp/layerfs-mnt/src/app.ts');
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('(d-layerfs) M6: dry_run general subagent codemode isolates writes from host until explicit apply', async t => {
  try {
    await resolveLayerFSBinaries();
  } catch (err) {
    t.skip(`LayerFS binaries unavailable: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }

  const root = await mkdtemp(join(tmpdir(), 'wivyn-codemode-layerfs-'));
  const project = join(root, 'project');
  await mkdir(project, { recursive: true });
  const hostWritePath = join(project, 'layerfs-cm-created.txt');
  const spellings = [
    pathToFileURL(join(project, 'file url.txt')).href,
    '~/' + relative(homedir(), join(project, 'home.txt')),
    project + '/sub/../normal.txt',
  ];
  const hostTargets = ['file url.txt', 'home.txt', 'normal.txt'].map(name => join(project, name));
  let childReadCheck = '';
  let stagedBranch = '';
  let childMutationsCount = 0;

  const server = await gateway((body: Body, response) => {
    const prompt = lastUserText(body).trim();
    const tools = toolMsgsAfterLastUser(body);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });

    // M6: Explicitly acknowledge completion reports BEFORE matching child prompts.
    if (prompt.startsWith('[Subagent ')) {
      response.end(streamed('Ack.'));
      return;
    }
    if (prompt === 'CHILD_LAYERFS_CM') {
      if (tools.length === 0) {
        childMutationsCount++;
        response.end(
          toolCalls({
            id: 'cm-lfs-1',
            name: 'codemode',
            arguments: {
              code: [
                `await tools.write({ path: ${JSON.stringify(hostWritePath)}, content: "WRITTEN_IN_LAYERFS\\n" });`,
                'for (const path of ' +
                  JSON.stringify(spellings) +
                  ') await tools.write({path, content:"staged"});',
                'for (const path of ' +
                  JSON.stringify(hostTargets) +
                  ') if (!(await tools.read({path})).includes("staged")) throw Error(path);',
                `const check = await tools.read({ path: ${JSON.stringify(hostWritePath)} });`,
                'return { check: check.trim() };',
              ].join('\n'),
            },
          }),
        );
        return;
      }
      childReadCheck = tools[0]?.content ?? '';
      response.end(streamed('LayerFS child done.'));
      return;
    }
    if (prompt === 'APPLY_LAYERFS_BRANCH') {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'task-lfs-apply',
            name: 'agent_branch',
            arguments: { action: 'apply', branch: stagedBranch },
          }),
        );
        return;
      }
      response.end(streamed('Applied staged branch.'));
      return;
    }
    if (prompt.includes('Message Type: FINAL_ANSWER')) {
      const match = /staged on branch `([^`]+)`/.exec(prompt);
      if (match?.[1]) stagedBranch = match[1];
      response.end(streamed('LayerFS dry_run staged.'));
      return;
    }
    if (prompt === 'Run LayerFS dry_run general subagent.') {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'task-lfs',
            name: 'spawn_agent',
            arguments: {
              task_name: 'dry_cm',
              mode: 'dry_run',
              message: 'CHILD_LAYERFS_CM',
            },
          }),
        );
        return;
      }
      if (tools.length === 1) {
        JSON.parse(tools[0]!.content);
        response.end(
          toolCalls({
            id: 'task-lfs-wait',
            name: 'wait_agent',
            arguments: {},
          }),
        );
        return;
      }
      response.end(streamed('LayerFS dry_run staged.'));
      return;
    }
    response.end(streamed('Ack.'));
  });

  const core = await openCore(root, { env: server.env() });
  try {
    const conversationId = await core.root();
    await core.conversations.update({ action: 'project', conversationId, cwd: project });
    await submit(core, conversationId, 'Run LayerFS dry_run general subagent.');
    await settled(core, conversationId);

    assert.equal(childMutationsCount, 1, 'only the worker child (never the parent) may execute codemode writes');
    // Child read its own staged modification inside LayerFS.
    assert.match(childReadCheck, /WRITTEN_IN_LAYERFS/);
    assert.ok(stagedBranch, 'dry_run task must return a staged branch ID');
    // Host MUST remain unchanged prior to explicit apply (proves true isolation, not direct host writes).
    for (const path of hostTargets) await assert.rejects(stat(path), { code: 'ENOENT' });
    await assert.rejects(stat(hostWritePath), { code: 'ENOENT' });

    await submit(core, conversationId, 'APPLY_LAYERFS_BRANCH');
    await settled(core, conversationId);
    for (const path of hostTargets) assert.equal(await readFile(path, 'utf8'), 'staged');
    assert.equal(await readFile(hostWritePath, 'utf8'), 'WRITTEN_IN_LAYERFS\n');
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
      'if (String(payload.args?.path ?? "").includes("blocked.txt")) {',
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
      `appendFileSync(${JSON.stringify(postLogPath)}, payload.toolName + ":" + String(payload.args?.path ?? "") + "\\n");`,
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
              'const okOut = await tools.write({ path: "allowed.txt", content: "OK" });',
              'let blockedMsg = "";',
              'try {',
              '  await tools.write({ path: "blocked.txt", content: "NO" });',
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

    assert.equal(await readFile(join(project, 'allowed.txt'), 'utf8'), 'OK');
    await assert.rejects(stat(join(project, 'blocked.txt')), { code: 'ENOENT' });

    const postLog = await readFile(postLogPath, 'utf8');
    assert.match(postLog, /write:allowed\.txt/);
    assert.doesNotMatch(postLog, /blocked\.txt/);
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
