import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AssistantMessage, ToolResultMessage, UserMessage } from '@earendil-works/pi-ai';
import type { EntryRecord } from '@earendil-works/pi-durable';
import { SubmissionSchema } from '@wivyn/protocol';
import { normalizeCodemodeSourceTimeout } from '../../runtime/codemode-evidence.js';
import { extractFileOps } from '../../runtime/context-files.js';
import { BACKGROUND_CONTEXT } from '../../runtime/module.js';
import { resolveAllowedSpillDirs } from '../../runtime/tool-output.js';
import { gateway, openCore, settled, streamed, toolCalls, type TestCore } from '../../testing/core.js';
import { createContextCapture } from '../../testing/harness/controls.js';
import { createMockMcpTransportFactory, MockMcpServer } from '../../testing/mock-mcp.js';
import { clearEligibleToolResults, CLEARABLE_TOOL_NAMES } from '../context/clearing.js';
import { extractWorkingStateRecentFiles, renderWorkingStateReminder } from '../context/working-state.js';
import { resolveLayerFSBinaries } from '../task/layerfs.js';
import { remapSubagentToolArgs } from '../task/helpers.js';
import { extractTurnCompletionEvidence, TurnEvidenceDoc } from '../conversations/evidence.js';

type Body = {
  messages: { role: string; content: unknown; tool_call_id?: string }[];
  tools?: { function: { name: string } }[];
};

const submit = (core: TestCore, conversationId: string, message: string) =>
  core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message }),
  );

function lastUserText(body: Body): string {
  for (let i = body.messages.length - 1; i >= 0; i--) {
    const msg = body.messages[i]!;
    if (msg.role === 'user') {
      return typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content);
    }
  }
  return '';
}

function toolMsgsAfterLastUser(body: Body): { content: string; tool_call_id?: string }[] {
  let lastUser = -1;
  for (let i = body.messages.length - 1; i >= 0; i--) {
    if (body.messages[i]!.role === 'user') {
      lastUser = i;
      break;
    }
  }
  return body.messages
    .slice(lastUser + 1)
    .filter(m => m.role === 'tool')
    .map(m => ({
      content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
      ...(m.tool_call_id ? { tool_call_id: m.tool_call_id } : {}),
    }));
}

function systemTextOf(body: Body): string {
  return JSON.stringify(body.messages.filter(m => m.role === 'system'));
}

async function containsCanary(root: string, canary: string): Promise<boolean> {
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const bytes = await readFile(join(entry.parentPath, entry.name));
    if (bytes.includes(canary)) return true;
  }
  return false;
}

async function durableEntries(
  capture: ReturnType<typeof createContextCapture>,
  conversationId: string,
): Promise<readonly EntryRecord[]> {
  const native = await capture.context.use('conversations').resolve(conversationId);
  return (await native.entries({ order: 'ascending' }, 200, undefined, BACKGROUND_CONTEXT)).items;
}

test('normalizeCodemodeSourceTimeout applies 60s default, clamps ceiling at 300s, and preserves max_output_tokens', () => {
  const plain = normalizeCodemodeSourceTimeout('return 1;');
  assert.equal(plain.source, '// @options: {"timeout_ms":60000}\nreturn 1;');
  assert.equal(plain.maxOutputTokens, undefined);

  const clamped = normalizeCodemodeSourceTimeout('// @options: {"timeout_ms": 999999, "max_output_tokens": 1200}\nreturn 2;');
  assert.equal(clamped.source, '// @options: {"timeout_ms":300000,"max_output_tokens":1200}\nreturn 2;');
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
                'const forbidden = ["ask_owner", "plan_ready", "task", "codemode"];',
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
    for (const forbidden of ['ask_owner', 'plan_ready', 'task', 'codemode']) {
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
              'return { readOk: readOut.includes("PLAN_READ_OK"), attempts };',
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
    assert.match(resText, /"write":"BLOCKED:.*Not while planning/);
    assert.match(resText, /"edit":"BLOCKED:.*Not while planning/);
    assert.match(resText, /"bash":"BLOCKED:.*Not while planning/);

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
                'for (const name of ["write", "edit", "bash", "memory_write", "task"]) {',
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

    if (prompt.includes('PARENT_RUN_SUBAGENTS')) {
      if (tools.length === 0) {
        response.end(
          toolCalls(
            {
              id: 'task-explore',
              name: 'task',
              arguments: {
                kind: 'explore',
                description: 'Explore with codemode',
                prompt: 'CHILD_EXPLORE_CM',
              },
            },
            {
              id: 'task-general',
              name: 'task',
              arguments: {
                kind: 'general',
                description: 'General with codemode',
                prompt: 'CHILD_GENERAL_CM',
              },
            },
          ),
        );
        return;
      }
      response.end(streamed('Both subagents finished.'));
      return;
    }

    response.end(streamed('Fallback.'));
  });

  const core = await openCore(root, { env: server.env() });
  try {
    const conversationId = await core.root();

    await submit(core, conversationId, 'PARENT_RUN_SUBAGENTS');
    await settled(core, conversationId);

    assert.ok(exploreOffered.includes('codemode'), 'explore subagent must be offered codemode');
    assert.ok(!exploreOffered.includes('write'));
    assert.ok(!exploreOffered.includes('bash'));
    assert.match(exploreScriptResult, /"readOk":true/);
    assert.match(
      exploreScriptResult,
      /"blocked":\{"write":true,"edit":true,"bash":true,"memory_write":true,"task":true\}/,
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

test('(d-layerfs) general subagent codemode remaps host paths inside live LayerFS workspace', async t => {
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

  const server = await gateway((body: Body, response) => {
    const prompt = lastUserText(body);
    const tools = toolMsgsAfterLastUser(body);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (prompt.includes('CHILD_LAYERFS_CM')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'cm-lfs-1',
            name: 'codemode',
            arguments: {
              code: [
                `await tools.write({ path: ${JSON.stringify(hostWritePath)}, content: "WRITTEN_IN_LAYERFS\\n" });`,
                `const check = await tools.read({ path: ${JSON.stringify(hostWritePath)} });`,
                'return { check: check.trim() };',
              ].join('\n'),
            },
          }),
        );
        return;
      }
      response.end(streamed('LayerFS child done.'));
      return;
    }
    if (tools.length === 0) {
      response.end(
        toolCalls({
          id: 'task-lfs',
          name: 'task',
          arguments: { kind: 'general', description: 'LayerFS codemode', prompt: 'CHILD_LAYERFS_CM' },
        }),
      );
      return;
    }
    response.end(streamed('LayerFS parent done.'));
  });

  const core = await openCore(root, { env: server.env() });
  try {
    const conversationId = await core.root();
    await core.conversations.update({ action: 'project', conversationId, cwd: project });
    await submit(core, conversationId, 'Run LayerFS general subagent.');
    await settled(core, conversationId);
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
                'await tools.edit({ path: "app.js", oldText: "val = 1", newText: "val = 2" });',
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
        model: [{ role: 'user', content: 'Fix app.js and verify with `node --check app.js`.', timestamp: 1 } as UserMessage],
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
      const auth = entry.kind === 'http' ? entry.headers.Authorization ?? '' : '';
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
    assert.match(outputText, new RegExp(`\\[full output saved to ${spillPath!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));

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
      .find((m): m is AssistantMessage => m.role === 'assistant' && m.content.some(b => b.type === 'toolCall'));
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
    assert.ok(ops.readFiles.includes('notes.md'), `expected notes.md in readFiles: ${JSON.stringify(ops.readFiles)}`);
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

test('nested call replay after restart preserves prior nestedEvidence without double-counting', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-codemode-replay-'));
  const project = join(root, 'project');
  await mkdir(project, { recursive: true });
  await writeFile(join(project, 'target.js'), 'export const n = 1;\n', 'utf8');

  // Script calls edit (c1), then bash (c2) which waits until a gate file exists.
  // We close core1 after c1 completes while c2 is running, reopen core2, let c2 finish,
  // and verify c1 (replayed from NestedCallDoc) + c2 (live in core2) are both captured once!
  const gateFile = join(root, 'release-bash.flag');
  const scriptCode = [
    'await tools.edit({ path: "target.js", oldText: "n = 1", newText: "n = 2" });',
    `const res = await tools.bash({ command: ${JSON.stringify(`while [ ! -f "${gateFile}" ]; do sleep 0.05; done; node --check target.js`)} });`,
    'return { exitCode: res.exitCode };',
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
    response.end(streamed('Replayed script finished and verified.'));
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

    // Wait until c1 (edit) has modified target.js on disk (meaning c1 settled and c2 is waiting on gateFile).
    for (let i = 0; i < 200; i++) {
      const content = await readFile(join(project, 'target.js'), 'utf8').catch(() => '');
      if (content.includes('n = 2')) break;
      await new Promise(r => setTimeout(r, 25));
    }
    assert.equal(await readFile(join(project, 'target.js'), 'utf8'), 'export const n = 2;\n');

    // Close core1 while codemode is mid-flight (c1 completed, c2 still running -> interrupted/replayed).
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
    const details = cmMsg.details as { nestedEvidence?: Array<{ nestedCallId: string; toolName: string }> };
    const ev = details.nestedEvidence ?? [];
    const editEntries = ev.filter(item => item.toolName === 'edit');
    assert.equal(editEntries.length, 1, `c1 edit must be recovered once after restart, got: ${JSON.stringify(ev)}`);
    assert.equal(editEntries[0]!.nestedCallId, 'cm-replay-1/c1');

    // Verify M7 evidence counts the replayed edit exactly once!
    const extracted = extractTurnCompletionEvidence({
      requestId: req.requestId,
      ownerMessage: req.message,
      entries,
      candidateAnswerText: 'Fixed target.js.',
      lastAnswerEntryId: null,
      now: Date.now(),
    }).evidence;
    assert.equal(extracted.filesEdited.length, 1, 'replayed edit must be counted once in M7 evidence');
  } finally {
    await core1?.close().catch(() => {});
    await core2?.close().catch(() => {});
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
