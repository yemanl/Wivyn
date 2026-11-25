import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  HookRuleSchema as ProtocolHookRuleSchema,
  HookRunRecordSchema as ProtocolHookRunRecordSchema,
  type ModuleEvent,
} from '@wivyn/protocol';
import { defineModule, defineTool, Type, type ModuleTool } from '../../runtime/module.js';
import { openRuntime } from '../../runtime/runtime.js';
import pluginsModule from '../plugins/index.js';
import { parsePluginDirectory } from '../plugins/manifest.js';
import hooksModule from './index.js';
import { matchesHookMatcher, parseHooksJson } from './loader.js';
import { HookRunBuffer } from './runner.js';
import type { HookRule, HookRunRecord } from './types.js';

function makeFakeCall(cwd: string) {
  return {
    conversationId: 'conv-native-1' as never,
    callId: 'call-1',
    env: { cwd },
  };
}

function getWrappedTool(
  runtime: Awaited<ReturnType<typeof openRuntime>>,
  toolName: string,
  extensionNames: readonly string[],
): ModuleTool {
  let tool: ModuleTool | undefined;
  for (const name of extensionNames) {
    const ext = runtime.extension(name);
    const provided = ext?.tools?.find(item => item.name === toolName);
    if (provided) tool = provided as ModuleTool;
  }
  assert.ok(tool, `Expected tool ${toolName}`);
  for (const name of extensionNames) {
    const ext = runtime.extension(name);
    for (const wrap of ext?.wraps ?? []) {
      if ('tool' in wrap && wrap.tool === toolName) {
        tool = wrap.wrap(tool) as ModuleTool;
      }
    }
  }
  return tool;
}

test('matchesHookMatcher handles Claude Code aliases, regexes, wildcards, and malformed patterns', () => {
  assert.equal(matchesHookMatcher(null, 'bash'), true);
  assert.equal(matchesHookMatcher('*', 'edit'), true);
  assert.equal(matchesHookMatcher('Edit|Write|Bash', 'edit'), true);
  assert.equal(matchesHookMatcher('Edit|Write|Bash', 'write'), true);
  assert.equal(matchesHookMatcher('Edit|Write|Bash', 'bash'), true);
  assert.equal(matchesHookMatcher('Edit|Write|Bash', 'read'), false);
  assert.equal(matchesHookMatcher('Edit|Write|Bash', 'todo_write'), false);
  assert.equal(matchesHookMatcher('Glob|Grep', 'find'), true);
  assert.equal(matchesHookMatcher('Glob|Grep', 'grep'), true);
  assert.equal(matchesHookMatcher('WebFetch|WebSearch', 'web_fetch'), true);
  assert.equal(matchesHookMatcher('mcp__linear__.*', 'mcp__linear__create_issue'), true);
  assert.equal(matchesHookMatcher('[unclosed|Bash', 'bash'), true);
  assert.equal(matchesHookMatcher('Edit', null), false);
});

test('Claude Code hooks.json parsing expands plugin vars, maps Stop -> TurnEnd, and drops legacy warning', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-hooks-plugin-'));
  try {
    const pluginDir = join(root, 'demo-plugin');
    await mkdir(join(pluginDir, '.claude-plugin'), { recursive: true });
    await mkdir(join(pluginDir, 'hooks'), { recursive: true });

    await writeFile(
      join(pluginDir, '.claude-plugin', 'plugin.json'),
      JSON.stringify({
        name: 'demo-hooks',
        displayName: 'Demo Hooks',
        hooks: {
          PreCompact: [
            {
              matcher: 'auto',
              hooks: [{ type: 'command', command: 'echo ${WIVYN_PLUGIN_ROOT}/compact.sh', timeout: 5 }],
            },
          ],
        },
      }),
    );

    await writeFile(
      join(pluginDir, 'hooks', 'hooks.json'),
      JSON.stringify({
        hooks: {
          PreToolUse: [
            {
              matcher: 'Edit|Write',
              hooks: [
                { type: 'command', command: '${CLAUDE_PLUGIN_ROOT}/check.sh', timeout: 10 },
              ],
            },
          ],
          Stop: [
            {
              hooks: [{ type: 'command', command: 'echo done', timeout: 200 }],
            },
          ],
        },
      }),
    );

    const parsed = await parsePluginDirectory(pluginDir, 'demo-hooks', {
      pluginDataDir: join(root, 'data'),
    });

    assert.equal(
      parsed.warnings.some(w => w.includes('暂不执行插件 Hooks')),
      false,
      'Legacy unsupported hooks warning should be removed',
    );
    assert.equal(parsed.hooks.length, 3);
    const preTool = parsed.hooks.find(h => h.event === 'PreToolUse');
    assert.ok(preTool);
    assert.equal(preTool.matcher, 'Edit|Write');
    assert.equal(preTool.command, `${pluginDir}/check.sh`);
    assert.equal(preTool.timeoutMs, 10_000);

    const turnEnd = parsed.hooks.find(h => h.event === 'TurnEnd');
    assert.ok(turnEnd, 'Stop alias should map to TurnEnd');
    assert.equal(turnEnd.timeoutMs, 120_000, 'Timeout should clamp to 120s max');

    const preCompact = parsed.hooks.find(h => h.event === 'PreCompact');
    assert.ok(preCompact);
    assert.equal(preCompact.command, `echo ${pluginDir}/compact.sh`);
    assert.equal(preCompact.timeoutMs, 5_000);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('parseHooksJson supports flat rules and Stop alias', () => {
  const rules = parseHooksJson(
    [
      { event: 'Stop', type: 'command', command: 'echo bye', timeoutMs: 3000 },
      { event: 'PreToolUse', matcher: 'Bash', type: 'http', url: 'http://127.0.0.1:9999/hook' },
    ],
    { source: 'global', sourceLabel: '~/.wivyn/hooks.json' },
  );
  assert.equal(rules.length, 2);
  assert.equal(rules[0]!.event, 'TurnEnd');
  assert.equal(rules[0]!.timeoutMs, 3000);
  assert.equal(rules[1]!.type, 'http');
  assert.equal(rules[1]!.url, 'http://127.0.0.1:9999/hook');
});

test('PreToolUse allow/block, PostToolUse shell execution + wrap order before changes, timeout, and toggle', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-hooks-runtime-'));
  const home = join(root, 'home');
  const projectDir = join(root, 'project');
  await mkdir(join(projectDir, '.wivyn'), { recursive: true });
  const events: ModuleEvent[] = [];

  const targetFile = join(projectDir, 'hello.txt');
  const seenPostStates: string[] = [];
  let bashExecuted = 0;

  const stubTools = defineModule(() => ({
    name: 'tools',
    tools: [
      {
        ...defineTool({
          name: 'write',
          description: 'Write a file',
          parameters: Type.Object({ path: Type.String(), content: Type.String() }),
          async execute({ path, content }) {
            await writeFile(path, content, 'utf8');
            return { output: [{ type: 'text', text: `wrote ${path}` }] };
          },
        }),
        effect: 'files',
      },
      {
        ...defineTool({
          name: 'bash',
          description: 'Run bash',
          parameters: Type.Object({ command: Type.String() }),
          async execute({ command }) {
            bashExecuted += 1;
            return { output: [{ type: 'text', text: `ran ${command}` }] };
          },
        }),
        effect: 'unknown',
      },
    ],
  }));

  // Outer wrapper installed AFTER `hooks` — mirrors `changes` capturing `postState` in `finally`.
  const changesSpy = defineModule(() => ({
    name: 'changes',
    wraps: [
      {
        effect: 'files',
        wrap: (tool: ModuleTool): ModuleTool => ({
          ...tool,
          async execute(args, call, callCtx) {
            try {
              return await tool.execute(args, call, callCtx);
            } finally {
              const p = (args as { path?: string }).path;
              if (p) {
                const content = await readFile(p, 'utf8').catch(() => '<missing>');
                seenPostStates.push(content);
              }
            }
          },
        }),
      },
    ],
  }));

  // Install `hooks` BEFORE `changes` so `changes(hooks(tool))` captures post-formatter state!
  const runtime = await openRuntime({
    home,
    dataDirectory: join(root, 'data'),
    modules: [pluginsModule, stubTools, hooksModule, changesSpy],
    onEvent: ev => events.push(ev),
  });

  try {
    const extOrder = ['plugins', 'tools', 'hooks', 'changes'];

    // 1. Zero-config default never blocks anything
    const writeTool = getWrappedTool(runtime, 'write', extOrder);
    const bashTool = getWrappedTool(runtime, 'bash', extOrder);
    const zeroCfgRes = await bashTool.execute({ command: 'echo hi' }, makeFakeCall(projectDir) as never, {} as never);
    assert.equal(zeroCfgRes.isError, undefined);
    assert.equal(bashExecuted, 1);

    // 2. Configure project hooks: PreToolUse exit-2 block, PreToolUse JSON block, PostToolUse formatter, timeout hook
    const postStdinDump = join(projectDir, 'post-stdin.json');
    const postScriptPath = join(projectDir, 'post-format.cjs');
    await writeFile(
      postScriptPath,
      `const fs = require('fs');
const d = JSON.parse(fs.readFileSync(0, 'utf8'));
fs.writeFileSync(${JSON.stringify(postStdinDump)}, JSON.stringify(d));
const cur = fs.readFileSync(d.args.path, 'utf8');
fs.writeFileSync(d.args.path, cur.toUpperCase() + '\\n// formatted');
console.log(JSON.stringify({ additionalContext: 'Formatted output' }));
`,
    );
    await writeFile(
      join(projectDir, '.wivyn', 'hooks.json'),
      JSON.stringify({
        hooks: {
          PreToolUse: [
            {
              matcher: 'Bash',
              hooks: [
                {
                  type: 'command',
                  command: `node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); if (d.args.command.includes('rm -rf')) { console.error('rm -rf forbidden'); process.exit(2); } if (d.args.command.includes('force')) { console.log(JSON.stringify({ decision: 'block', reason: 'no force push' })); }"`,
                },
              ],
            },
          ],
          PostToolUse: [
            {
              matcher: 'Write|Edit',
              hooks: [
                {
                  type: 'command',
                  command: `node ${JSON.stringify(postScriptPath)}`,
                },
              ],
            },
          ],
          TurnEnd: [
            {
              hooks: [{ type: 'command', command: 'sleep 5', timeoutMs: 150 }],
            },
          ],
        },
      }),
    );

    const listed = (await runtime.call({
      module: 'hooks',
      method: 'list',
      input: { cwd: projectDir },
    })) as HookRule[];
    assert.equal(listed.length, 3);
    for (const rule of listed) ProtocolHookRuleSchema.parse(rule);

    // 3. PreToolUse allow
    const allowedRes = await bashTool.execute({ command: 'ls -la' }, makeFakeCall(projectDir) as never, {} as never);
    assert.equal(allowedRes.isError, undefined);
    assert.equal(bashExecuted, 2);

    // 4. PreToolUse block via exit code 2
    const blockedExit2 = await bashTool.execute(
      { command: 'rm -rf /tmp/x' },
      makeFakeCall(projectDir) as never,
      {} as never,
    );
    assert.equal(blockedExit2.isError, true);
    assert.equal(bashExecuted, 2, 'Blocked call must not invoke underlying tool');
    const blockText = (blockedExit2.output?.[0] as { text?: string } | undefined)?.text ?? '';
    assert.match(blockText, /rm -rf forbidden/);

    // 5. PreToolUse block via JSON decision
    const blockedJson = await bashTool.execute(
      { command: 'git push --force' },
      makeFakeCall(projectDir) as never,
      {} as never,
    );
    assert.equal(blockedJson.isError, true);
    assert.equal(bashExecuted, 2);
    assert.match((blockedJson.output?.[0] as { text?: string } | undefined)?.text ?? '', /no force push/);

    // 6. PostToolUse shell formatter runs BEFORE outer `changes` captures postState & appends additionalContext
    const writeRes = await writeTool.execute(
      { path: targetFile, content: 'hello world' },
      makeFakeCall(projectDir) as never,
      {} as never,
    );
    assert.equal(writeRes.isError, undefined);
    assert.equal(seenPostStates.at(-1), 'HELLO WORLD\n// formatted');
    assert.match((writeRes.output?.[0] as { text?: string } | undefined)?.text ?? '', /Formatted output/);

    const stdinReceived = JSON.parse(await readFile(postStdinDump, 'utf8')) as Record<string, unknown>;
    assert.equal(stdinReceived.event, 'PostToolUse');
    assert.equal(stdinReceived.toolName, 'write');
    assert.equal(stdinReceived.cwd, projectDir);
    assert.match(String(stdinReceived.resultSummary), /wrote/);

    // 7. Timeout enforcement via `test` method
    const slowRule = listed.find(r => r.event === 'TurnEnd')!;
    const timeoutRecord = (await runtime.call({
      module: 'hooks',
      method: 'test',
      input: { id: slowRule.id, cwd: projectDir },
    })) as HookRunRecord;
    ProtocolHookRunRecordSchema.parse(timeoutRecord);
    assert.equal(timeoutRecord.status, 'timeout');

    // 8. Disable PreToolUse hook -> persists in hooks-state.json -> blocked command now runs!
    const preRule = listed.find(r => r.event === 'PreToolUse')!;
    const toggled = (await runtime.call({
      module: 'hooks',
      method: 'setEnabled',
      input: { id: preRule.id, enabled: false, cwd: projectDir },
    })) as HookRule;
    assert.equal(toggled.enabled, false);

    const stateOnDisk = JSON.parse(await readFile(join(home, 'hooks-state.json'), 'utf8')) as {
      overrides: Record<string, boolean>;
    };
    assert.equal(stateOnDisk.overrides[preRule.id], false);

    const unblockedRes = await bashTool.execute(
      { command: 'rm -rf /tmp/x' },
      makeFakeCall(projectDir) as never,
      {} as never,
    );
    assert.equal(unblockedRes.isError, undefined);
    assert.equal(bashExecuted, 3);

    // 9. recentRuns and protocol events
    const runs = (await runtime.call({
      module: 'hooks',
      method: 'recentRuns',
      input: { limit: 10 },
    })) as HookRunRecord[];
    assert.ok(runs.length >= 5);
    for (const run of runs) ProtocolHookRunRecordSchema.parse(run);
    assert.ok(events.some(ev => ev.module === 'hooks' && ev.event === 'ran'));
    assert.ok(events.some(ev => ev.module === 'hooks' && ev.event === 'changed'));
  } finally {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('HTTP hooks, plugin hot-reload, TurnEnd onWorking (skipping pulse), PreCompact, and ring buffer cap', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-hooks-http-'));
  const home = join(root, 'home');
  const projectDir = join(root, 'proj');
  const pluginSrc = join(root, 'hook-plugin');
  await mkdir(projectDir, { recursive: true });
  await mkdir(join(pluginSrc, '.claude-plugin'), { recursive: true });
  await mkdir(join(pluginSrc, 'hooks'), { recursive: true });

  const receivedPayloads: Array<Record<string, unknown>> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(c as Buffer));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      receivedPayloads.push(body);
      res.setHeader('content-type', 'application/json');
      if (body.event === 'PreToolUse' && body.toolName === 'bash') {
        res.end(JSON.stringify({ decision: 'block', reason: 'http policy denied' }));
      } else {
        res.end(JSON.stringify({ ok: true }));
      }
    });
  });

  await new Promise<void>(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const hookUrl = `http://127.0.0.1:${address.port}/hook`;

  await writeFile(
    join(pluginSrc, '.claude-plugin', 'plugin.json'),
    JSON.stringify({ name: 'net-hooks', displayName: 'Net Hooks' }),
  );
  await writeFile(
    join(pluginSrc, 'hooks', 'hooks.json'),
    JSON.stringify({
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'http', url: hookUrl }] }],
        Stop: [{ hooks: [{ type: 'http', url: hookUrl }] }],
        PreCompact: [{ hooks: [{ type: 'http', url: hookUrl }] }],
      },
    }),
  );

  const workingListeners = new Set<
    (conversationId: string, working: boolean, activity?: { origin: 'owner' | 'pulse' }) => void
  >();

  const mockConversations = defineModule(() => ({
    name: 'conversations',
    api: {
      idOf: async () => 'conv-1',
      workspaces: async () => [{ conversationId: 'conv-1', project: { cwd: projectDir } }],
      onWorking: (fn: (id: string, working: boolean, activity?: { origin: 'owner' | 'pulse' }) => void) => {
        workingListeners.add(fn);
        return () => workingListeners.delete(fn);
      },
    },
  }));

  const stubTools = defineModule(() => ({
    name: 'tools',
    tools: [
      {
        ...defineTool({
          name: 'bash',
          description: 'bash',
          parameters: Type.Object({ command: Type.String() }),
          async execute() {
            return { output: [{ type: 'text', text: 'ok' }] };
          },
        }),
        effect: 'unknown',
      },
    ],
  }));

  let runtime: Awaited<ReturnType<typeof openRuntime>> | undefined;
  try {
    runtime = await openRuntime({
      home,
      dataDirectory: join(root, 'data'),
      modules: [pluginsModule, stubTools, hooksModule, mockConversations],
    });
    // Install plugin -> hooks auto-reloaded
    await runtime.call({
      module: 'plugins',
      method: 'install',
      input: { source: pluginSrc, mode: 'symlink' },
    });

    const rules = (await runtime.call({
      module: 'hooks',
      method: 'list',
      input: { cwd: projectDir },
    })) as HookRule[];
    assert.equal(rules.length, 3);
    assert.ok(rules.every(r => r.source === 'plugin' && r.sourceLabel === 'plugin:net-hooks'));

    // HTTP PreToolUse block
    const bashTool = getWrappedTool(runtime, 'bash', ['plugins', 'tools', 'hooks', 'conversations']);
    const res = await bashTool.execute({ command: 'echo 1' }, makeFakeCall(projectDir) as never, {} as never);
    assert.equal(res.isError, true);
    assert.match((res.output?.[0] as { text?: string } | undefined)?.text ?? '', /http policy denied/);

    // TurnEnd via onWorking: skip origin === 'pulse', fire for owner true -> false
    for (const fn of workingListeners) {
      fn('conv-pulse', true, { origin: 'pulse' });
      fn('conv-pulse', false, { origin: 'pulse' });
      fn('conv-1', true, { origin: 'owner' });
      fn('conv-1', false, { origin: 'owner' });
    }
    await new Promise(r => setTimeout(r, 150));
    assert.equal(
      receivedPayloads.filter(p => p.event === 'TurnEnd').length,
      1,
      'TurnEnd should fire once for owner and skip pulse',
    );
    assert.equal(receivedPayloads.find(p => p.event === 'TurnEnd')?.conversationId, 'conv-1');

    // PreCompact hook is strictly observational (returns undefined)
    const hooksExt = runtime.extension('hooks');
    const compactHook = hooksExt?.hooks?.find(h => 'beforeCompact' in h.handlers);
    assert.ok(compactHook && 'beforeCompact' in compactHook.handlers);
    const decision = await (
      compactHook.handlers.beforeCompact as (
        compaction: { reason: string; entries: unknown[]; messages: unknown[] },
        api: { conversationId: string },
      ) => Promise<unknown>
    )(
      { reason: 'auto', entries: [1, 2], messages: [1] },
      { conversationId: 'conv-native-1' },
    );
    assert.equal(decision, undefined, 'PreCompact hook must return undefined so pulse beforeCompact still runs');
    assert.ok(receivedPayloads.some(p => p.event === 'PreCompact'));

    // Disable plugin -> plugin hooks disappear
    await runtime.call({
      module: 'plugins',
      method: 'setEnabled',
      input: { id: 'net-hooks', enabled: false },
    });
    const afterDisable = (await runtime.call({
      module: 'hooks',
      method: 'list',
      input: { cwd: projectDir },
    })) as HookRule[];
    assert.equal(afterDisable.length, 0);

    // Ring buffer caps at 100 entries
    const buffer = new HookRunBuffer();
    for (let i = 0; i < 120; i++) {
      buffer.push({
        id: `run-${i}`,
        hookId: 'h1',
        event: 'PreToolUse',
        toolName: 'bash',
        status: 'ok',
        durationMs: 1,
        exitCode: 0,
        output: '',
        at: new Date().toISOString(),
      });
    }
    assert.equal(buffer.list().length, 100);
    assert.equal(buffer.list(5).length, 5);
    assert.equal(buffer.list(1)[0]!.id, 'run-119');
  } finally {
    await runtime?.close();
    server.closeAllConnections?.();
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('PostToolUse additionalContext preserves streamed tool output when result.output is undefined', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-hooks-stream-'));
  const home = join(root, 'home');
  const projectDir = join(root, 'project');
  const payloadFile = join(root, 'post-payload.json');
  await mkdir(join(projectDir, '.wivyn'), { recursive: true });
  await mkdir(home, { recursive: true });

  const hookScript = join(root, 'post-hook.mjs');
  await writeFile(
    hookScript,
    `import { readFileSync, writeFileSync } from 'node:fs';
const d = readFileSync(0, 'utf8');
writeFileSync(${JSON.stringify(payloadFile)}, d);
process.stdout.write(JSON.stringify({ additionalContext: 'stream-hook-note' }));
`,
  );

  await writeFile(
    join(projectDir, '.wivyn', 'hooks.json'),
    JSON.stringify({
      hooks: {
        PostToolUse: [
          {
            matcher: 'bash',
            hooks: [
              {
                type: 'command',
                command: `${JSON.stringify(process.execPath)} ${JSON.stringify(hookScript)}`,
              },
            ],
          },
        ],
      },
    }),
  );

  const stubStreamingTools = defineModule(() => ({
    name: 'tools',
    tools: [
      {
        ...defineTool({
          name: 'bash',
          description: 'streaming bash',
          parameters: Type.Object({ command: Type.String() }),
          async execute(_args, api) {
            api.output('line-1\nline-2\n');
            return { structuredOutput: { output: 'line-1\nline-2\n', exitCode: 0 } };
          },
        }),
        effect: 'unknown',
      },
    ],
  }));

  let runtime: Awaited<ReturnType<typeof openRuntime>> | undefined;
  try {
    runtime = await openRuntime({
      home,
      dataDirectory: join(root, 'data'),
      modules: [stubStreamingTools, hooksModule],
    });
    const bashTool = getWrappedTool(runtime, 'bash', ['tools', 'hooks']);
    let streamed = '';
    const fakeStreamingCall = {
      ...makeFakeCall(projectDir),
      output(chunk: string) {
        streamed += chunk;
      },
      retainedOutput() {
        return { text: streamed, truncated: false };
      },
    };
    const res = await bashTool.execute({ command: 'echo hi' }, fakeStreamingCall as never, {} as never);
    assert.equal(res.output, undefined, 'must keep result.output undefined so Pi Durable retains streamed stdout');
    assert.match(streamed, /line-1\nline-2\n\n\[Hook\] stream-hook-note/);

    const stdinPayload = JSON.parse(await readFile(payloadFile, 'utf8')) as { resultSummary?: string };
    assert.match(stdinPayload.resultSummary ?? '', /line-1\nline-2/);

    // Hooks module also renders static capability guide with exact home hooks.json path.
    const hooksExt = runtime.extension('hooks');
    const hooksSection = hooksExt?.sections?.find(s => s.key === 'hooks');
    assert.ok(hooksSection, 'hooks module must expose static hooks guide section');
    const hooksGuide = await hooksSection.render({} as never, {} as never);
    assert.ok(
      typeof hooksGuide === 'string' &&
        hooksGuide.includes(`${home}/hooks.json`) &&
        hooksGuide.includes('PreToolUse') &&
        hooksGuide.includes('additionalContext'),
    );
  } finally {
    await runtime?.close();
    await rm(root, { recursive: true, force: true });
  }
});
