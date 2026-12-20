import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, link, lstat, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { createClient, conversations, models, processes, SubmissionSchema } from '@wivyn/protocol';
import { builtInModules } from '../modules/index.js';
import { gateway, settled, streamed, toolCalls, until } from '../testing/core.js';
import { defaultChannelPaths, migrateLegacyCheckoutData, validateRuntimePaths } from './channels.js';
import { lockDataDirectory } from './lock.js';
import { defineModule } from './module.js';
import { openRuntime } from './runtime.js';
import { seedChannelHome } from './seed.js';
import { startCore } from './serve.js';

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test('channel path validation rejects nested roots, symlinked Stable aliases, shared homes and stale locks', async () => {
  const userHome = await mkdtemp(join(tmpdir(), 'wivyn-channels-'));
  try {
    const stable = defaultChannelPaths('stable', { userHome });
    const nightly = defaultChannelPaths('nightly', { userHome });

    await assert.rejects(
      validateRuntimePaths({ home: stable.home, dataDirectory: join(stable.home, 'data'), channel: 'stable', userHome }),
      /invalid_runtime_paths/,
      'home and dataDirectory cannot nest',
    );
    await assert.rejects(
      validateRuntimePaths({ home: stable.home, dataDirectory: nightly.dataDirectory, channel: 'nightly', userHome }),
      /channel_path_conflict/,
      'Nightly cannot point at Stable home',
    );

    // A symlinked parent directory cannot disguise Stable's home as a Nightly override even before leaf folders exist.
    await mkdir(stable.home, { recursive: true });
    const aliasParent = join(userHome, 'alias-to-stable');
    await symlink(stable.home, aliasParent);
    await assert.rejects(
      validateRuntimePaths({ home: join(aliasParent, 'nested'), dataDirectory: nightly.dataDirectory, channel: 'nightly', userHome }),
      /channel_path_conflict/,
      'symlinked ancestor pointing into Stable is rejected before creation',
    );

    // Two runtimes with separate data directories still cannot share one Wivyn home concurrently.
    const sharedHome = join(userHome, 'custom-home');
    const dataA = join(userHome, 'data-a');
    const dataB = join(userHome, 'data-b');
    const first = await openRuntime({ home: sharedHome, dataDirectory: dataA, modules: [] });
    try {
      await assert.rejects(
        openRuntime({ home: sharedHome, dataDirectory: dataB, modules: [] }),
        /Wivyn home directory is already locked/,
      );
      await assert.rejects(stat(join(dataB, 'engine.lock')), { code: 'ENOENT' }, 'failed second open releases its data lock');
    } finally {
      await first.close();
    }

    // Stale lock recovery: a dead PID or a live PID with a mismatched start timestamp is reclaimed, while a live matching lock blocks.
    const staleData = join(userHome, 'stale-data');
    await mkdir(join(staleData, 'engine.lock'), { recursive: true, mode: 0o700 });
    await writeFile(
      join(staleData, 'engine.lock', 'owner'),
      JSON.stringify({ pid: process.pid, startedAt: Date.now() - 86_400_000 }) + '\n',
      { mode: 0o600 },
    );
    const releaseReclaimed = await lockDataDirectory(staleData);
    await assert.rejects(lockDataDirectory(staleData), /already locked/);
    await releaseReclaimed();
  } finally {
    await rm(userHome, { recursive: true, force: true });
  }
});

test('one-time checkout SQLite migration preserves Stable history and refuses directories claimed by dev', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-migration-'));
  const server = await gateway((_body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('来自旧仓库数据库的回复。'));
  });
  try {
    const userHome = join(root, 'user');
    const legacyHome = join(userHome, '.wivyn');
    const legacyData = join(root, 'repo', 'data');
    const stableData = join(userHome, 'Library', 'Application Support', 'Wivyn');

    // Create a real conversation in legacy `<repo>/data/wivyn.sqlite` (no channel marker yet).
    const legacyHost = await openRuntime({
      home: legacyHome,
      dataDirectory: legacyData,
      modules: builtInModules({ env: server.env() }),
      off: ['title'],
    });
    const legacyConv = createClient(conversations, () => ({
      call: (module, method, input) => legacyHost.call({ module, method, input }),
      on: () => () => {},
    }));
    const listBefore = await legacyConv.list({});
    const rootId = listBefore.conversations[0]!.conversationId;
    await legacyConv.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId: rootId, requestId: randomUUID(), message: '迁移前的问题' }));
    await until(async () => (await legacyConv.snapshot({ conversationId: rootId })).turns.every(t => t.status === 'answered'));
    await legacyHost.close();

    const firstMigration = await migrateLegacyCheckoutData({
      legacyDataDirectory: legacyData,
      stableDataDirectory: stableData,
    });
    assert.equal(firstMigration.status, 'migrated');
    const dbStat = await stat(join(stableData, 'wivyn.sqlite'));
    assert.equal(dbStat.mode & 0o777, 0o600);
    await assert.rejects(stat(join(legacyData, 'wivyn.sqlite')), { code: 'ENOENT' });
    await stat(join(legacyData, 'wivyn.sqlite.migrated-to-stable'));

    // Second run is idempotent.
    const secondMigration = await migrateLegacyCheckoutData({
      legacyDataDirectory: legacyData,
      stableDataDirectory: stableData,
    });
    assert.equal(secondMigration.status, 'already_migrated');

    // Opening Stable on `stableData` sees the migrated conversation history intact.
    const stableHost = await openRuntime({
      home: legacyHome,
      dataDirectory: stableData,
      channel: 'stable',
      userHome,
      modules: builtInModules({ env: server.env() }),
      off: ['title'],
    });
    try {
      const stableConv = createClient(conversations, () => ({
        call: (module, method, input) => stableHost.call({ module, method, input }),
        on: () => () => {},
      }));
      const snap = await stableConv.snapshot({ conversationId: rootId });
      assert.ok(snap.items.some(item => item.type === 'message' && item.text.includes('来自旧仓库数据库的回复。')));
    } finally {
      await stableHost.close();
    }

    // A directory already claimed by `dev` is never migrated into a fresh Stable directory.
    const devHome = join(userHome, '.wivyn-dev');
    const devData = join(root, 'repo-two', 'data');
    const devHost = await openRuntime({ home: devHome, dataDirectory: devData, channel: 'dev', userHome, modules: [] });
    await devHost.close();
    const freshStable = join(root, 'fresh-stable');
    const refused = await migrateLegacyCheckoutData({
      legacyDataDirectory: devData,
      stableDataDirectory: freshStable,
    });
    assert.equal(refused.status, 'claimed_by_other_channel');
    await assert.rejects(stat(join(freshStable, 'wivyn.sqlite')), { code: 'ENOENT' });
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('Stable and Nightly run concurrently with isolated processes, FTS indexes, memories and configs across restarts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-dual-cores-'));
  const userHome = join(root, 'user');
  const stablePaths = defaultChannelPaths('stable', { userHome });
  const nightlyPaths = defaultChannelPaths('nightly', { userHome });
  const projectStable = join(root, 'proj-stable');
  const projectNightly = join(root, 'proj-nightly');
  await mkdir(projectStable, { recursive: true });
  await mkdir(projectNightly, { recursive: true });

  const server = await gateway((body, response) => {
    const toolMessages = body.messages.filter(m => m.role === 'tool');
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (!toolMessages.length) {
      response.end(toolCalls({ id: 'call_bg', name: 'process_start', arguments: { command: 'echo $$ > leader.pid; sleep 1000' } }));
    } else {
      response.end(streamed('已启动后台任务。'));
    }
  });

  // Each channel's own session_search, which only her tool reaches.
  const searches: Record<string, (query: string) => Promise<{ sessions: unknown[] }>> = {};
  const searchOf = (channel: string) => defineModule(ctx => ({ name: 'fixture-session-search', start() { searches[channel] = query => ctx.use('memory').search(query); } }));
  const stableHost = await openRuntime({
    home: stablePaths.home,
    dataDirectory: stablePaths.dataDirectory,
    channel: 'stable',
    userHome,
    modules: [...builtInModules({ env: server.env() }), searchOf('stable')],
    off: ['title'],
  });
  let nightlyHost = await openRuntime({
    home: nightlyPaths.home,
    dataDirectory: nightlyPaths.dataDirectory,
    channel: 'nightly',
    userHome,
    modules: [...builtInModules({ env: server.env() }), searchOf('nightly')],
    off: ['title'],
  });

  const clientSet = (host: Awaited<ReturnType<typeof openRuntime>>) => {
    const transport = () => ({ call: (module: string, method: string, input: unknown) => host.call({ module, method, input }), on: () => () => {} });
    return {
      conversations: createClient(conversations, transport),
      models: createClient(models, transport),
      processes: createClient(processes, transport),
    };
  };

  let stablePid = 0;
  let nightlyPid = 0;
  try {
    const stable = clientSet(stableHost);
    let nightly = clientSet(nightlyHost);

    const stableConvId = (await stable.conversations.list({})).conversations[0]!.conversationId;
    const nightlyConvId = (await nightly.conversations.list({})).conversations[0]!.conversationId;
    await stable.conversations.update({ action: 'project', conversationId: stableConvId, cwd: projectStable });
    await nightly.conversations.update({ action: 'project', conversationId: nightlyConvId, cwd: projectNightly });

    await stable.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId: stableConvId, requestId: randomUUID(), message: '启动 Stable 专属守护' }));
    await nightly.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId: nightlyConvId, requestId: randomUUID(), message: '启动 Nightly 沙盒守护' }));
    await settled({ conversations: stable.conversations } as never, stableConvId);
    await settled({ conversations: nightly.conversations } as never, nightlyConvId);

    stablePid = Number((await readFile(join(projectStable, 'leader.pid'), 'utf8')).trim());
    nightlyPid = Number((await readFile(join(projectNightly, 'leader.pid'), 'utf8')).trim());
    assert.ok(alive(stablePid) && alive(nightlyPid));

    // Module runtime state sits inside each channel's dataDirectory, never in home/modules.
    await assert.rejects(stat(join(stablePaths.home, 'modules')), { code: 'ENOENT' });
    await assert.rejects(stat(join(nightlyPaths.home, 'modules')), { code: 'ENOENT' });
    await stat(join(stablePaths.dataDirectory, 'modules', 'processes', 'running.json'));
    await stat(join(nightlyPaths.dataDirectory, 'modules', 'processes', 'running.json'));

    // Restarting Nightly cleans up Nightly's process and rebuilds/uses Nightly's index without touching Stable's running process!
    await nightlyHost.close();
    await until(() => !alive(nightlyPid), 'Nightly process ended on Nightly close');
    assert.ok(alive(stablePid), 'Stable background process stays alive across Nightly close');

    nightlyHost = await openRuntime({
      home: nightlyPaths.home,
      dataDirectory: nightlyPaths.dataDirectory,
      channel: 'nightly',
      userHome,
      modules: [...builtInModules({ env: server.env() }), searchOf('nightly')],
      off: ['title'],
    });
    nightly = clientSet(nightlyHost);
    assert.ok(alive(stablePid), 'Stable background process stays alive across Nightly restart');

    assert.equal((await searches.nightly!('Nightly 沙盒守护')).sessions.length, 1);
    assert.equal((await searches.stable!('Nightly 沙盒守护')).sessions.length, 0);
  } finally {
    await nightlyHost.close().catch(() => {});
    await stableHost.close().catch(() => {});
    if (stablePid) try { process.kill(-stablePid, 'SIGKILL'); } catch {}
    if (nightlyPid) try { process.kill(-nightlyPid, 'SIGKILL'); } catch {}
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('nightly:seed locks Nightly, preserves script exec bits, rewrites mcp.json paths, rejects links, rolls back on failure and never writes source', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-seed-'));
  const userHome = join(root, 'user');
  const stable = defaultChannelPaths('stable', { userHome });
  const nightly = defaultChannelPaths('nightly', { userHome });

  try {
    await mkdir(join(stable.home, 'skills', 'deploy', 'scripts'), { recursive: true, mode: 0o700 });
    await mkdir(join(stable.home, 'modules', 'processes'), { recursive: true, mode: 0o700 });

    await writeFile(join(stable.home, 'web.json'), '{"provider":"brave","apiKey":"synthetic"}\n', { mode: 0o600 });
    await writeFile(join(stable.home, 'config.json'), '{"providers":[],"defaultModel":{"provider":"p","modelId":"m"},"compaction":{"enabled":true,"thresholdPercent":85}}\n', { mode: 0o600 });
    await writeFile(join(stable.home, 'skills', 'deploy', 'SKILL.md'), '---\nname: deploy\ndescription: Deploy helper\n---\nRun script.\n', { mode: 0o600 });
    await writeFile(join(stable.home, 'skills', 'deploy', 'scripts', 'run.sh'), '#!/bin/sh\necho ok\n', { mode: 0o755 });
    await chmod(join(stable.home, 'skills', 'deploy', 'scripts', 'run.sh'), 0o755);
    await writeFile(
      join(stable.home, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          localTool: {
            command: 'node',
            args: ['~/.wivyn/skills/deploy/scripts/run.sh', `${stable.home}/extra.js`],
            cwd: '~/.wivyn',
            env: { CONFIG_PATH: `${stable.home}/config.json` },
          },
          remoteDocs: {
            url: 'https://example.com/mcp',
          },
        },
      }, null, 2),
      { mode: 0o600 },
    );
    // Forbidden artifacts in source home must never copy over.
    await writeFile(join(stable.home, 'wivyn.sqlite'), 'DO_NOT_COPY');
    await writeFile(join(stable.home, 'modules', 'processes', 'running.json'), '[{"pid":99999,"startedAt":1}]');

    const sourceBefore = await stat(join(stable.home, 'web.json'));

    // While Nightly is running, `seedChannelHome` refuses because Nightly holds `engine.lock` / `home.lock`.
    const liveNightly = await openRuntime({
      home: nightly.home,
      dataDirectory: nightly.dataDirectory,
      channel: 'nightly',
      userHome,
      modules: [],
    });
    await assert.rejects(
      seedChannelHome({ sourceHome: stable.home, targetHome: nightly.home, targetDataDirectory: nightly.dataDirectory, userHome }),
      /already locked/,
    );
    await liveNightly.close();

    // Normal seed succeeds, keeps permissions, rewrites MCP Stable references, skips SQLite/modules, and leaves source untouched.
    const seeded = await seedChannelHome({
      sourceHome: stable.home,
      targetHome: nightly.home,
      targetDataDirectory: nightly.dataDirectory,
      userHome,
    });
    assert.deepEqual(seeded.rewrittenMcpServers, ['localTool']);
    assert.deepEqual(seeded.externalMcpServers.sort(), ['localTool', 'remoteDocs']);
    assert.equal(await readFile(join(nightly.home, 'web.json'), 'utf8'), '{"provider":"brave","apiKey":"synthetic"}\n');
    assert.equal((await stat(join(nightly.home, 'config.json'))).mode & 0o777, 0o600);
    assert.equal((await stat(join(nightly.home, 'skills', 'deploy', 'scripts', 'run.sh'))).mode & 0o777, 0o700);
    await assert.rejects(stat(join(nightly.home, 'wivyn.sqlite')), { code: 'ENOENT' });
    await assert.rejects(stat(join(nightly.home, 'modules')), { code: 'ENOENT' });

    const rewrittenMcp = JSON.parse(await readFile(join(nightly.home, 'mcp.json'), 'utf8'));
    assert.equal(rewrittenMcp.mcpServers.localTool.cwd, '~/.wivyn-nightly');
    assert.deepEqual(rewrittenMcp.mcpServers.localTool.args, [
      '~/.wivyn-nightly/skills/deploy/scripts/run.sh',
      `${seeded.targetHome}/extra.js`,
    ]);
    assert.equal(rewrittenMcp.mcpServers.localTool.env.CONFIG_PATH, `${seeded.targetHome}/config.json`);

    const sourceAfter = await stat(join(stable.home, 'web.json'));
    assert.equal(sourceAfter.mtimeMs, sourceBefore.mtimeMs, 'source home is never modified');
    assert.notEqual((await lstat(join(nightly.home, 'web.json'))).ino, sourceBefore.ino, 'copied files never share inodes with Stable');

    // Mid-swap failure rolls back cleanly so Nightly keeps its existing files.
    await writeFile(join(nightly.home, 'web.json'), '{"provider":"brave","apiKey":"keep"}\n', { mode: 0o600 });
    await assert.rejects(
      seedChannelHome({
        sourceHome: stable.home,
        targetHome: nightly.home,
        targetDataDirectory: nightly.dataDirectory,
        userHome,
        beforeSwap(entryName) {
          if (entryName === 'skills') throw new Error('simulated_swap_failure');
        },
      }),
      /simulated_swap_failure/,
    );
    assert.equal(await readFile(join(nightly.home, 'web.json'), 'utf8'), '{"provider":"brave","apiKey":"keep"}\n');

    // Symlinks and hard links in source are rejected without corrupting Nightly.
    const symlinkPath = join(stable.home, 'skills', 'deploy', 'linked.md');
    await symlink(join(stable.home, 'web.json'), symlinkPath);
    await assert.rejects(
      seedChannelHome({ sourceHome: stable.home, targetHome: nightly.home, targetDataDirectory: nightly.dataDirectory, userHome }),
      /symbolic_link_forbidden/,
    );
    await rm(symlinkPath);

    const hardlinkPath = join(stable.home, 'skills', 'deploy', 'hardlinked.md');
    await link(join(stable.home, 'web.json'), hardlinkPath);
    await assert.rejects(
      seedChannelHome({ sourceHome: stable.home, targetHome: nightly.home, targetDataDirectory: nightly.dataDirectory, userHome }),
      /hard_link_forbidden/,
    );
    await rm(hardlinkPath);
    assert.equal(await readFile(join(nightly.home, 'web.json'), 'utf8'), '{"provider":"brave","apiKey":"keep"}\n');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('startCore enforces uitest explicit paths and skips CWD .env in release/uitest channels', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-serve-channel-'));
  const originalCwd = process.cwd();
  // Run inside Wivyn, the shell inherits the host channel's paths, which would satisfy uitest's explicit-path check.
  const keys = ['WIVYN_CHANNEL', 'WIVYN_OFF', 'WIVYN_DOTENV_LEAK_PROBE', 'WIVYN_HOME', 'WIVYN_DATA_DIRECTORY'] as const;
  const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  try {
    await writeFile(join(root, '.env'), 'WIVYN_DOTENV_LEAK_PROBE=leaked\n');
    process.chdir(root);

    const logs: string[] = [];
    const input1 = new PassThrough();
    const output1 = new PassThrough();
    process.env.WIVYN_CHANNEL = 'uitest';
    const failedChannel = await startCore({ input: input1, output: output1, log: msg => logs.push(msg), exit: () => {} });
    assert.ok(logs.some(line => line.includes('uitest_requires_explicit_paths')));
    assert.equal(process.env.WIVYN_DOTENV_LEAK_PROBE, undefined, 'uitest never loads CWD .env');
    input1.end();
    await failedChannel.closed;

    const userHome = join(root, 'user');
    process.env.WIVYN_OFF = 'probe';
    let starts = 0;
    const probe = defineModule(() => ({ name: 'probe', start() { starts++; } }));
    const nightly = defaultChannelPaths('nightly', { userHome });
    const input2 = new PassThrough();
    const output2 = new PassThrough();
    process.env.WIVYN_CHANNEL = 'nightly';
    const liveChannel = await startCore({
      input: input2,
      output: output2,
      userHome,
      home: nightly.home,
      dataDirectory: nightly.dataDirectory,
      modules: [probe],
      log: msg => logs.push(msg),
      exit: () => {},
    });
    assert.equal(process.env.WIVYN_DOTENV_LEAK_PROBE, undefined, 'nightly never loads CWD .env');
    input2.end();
    await liveChannel.closed;
    assert.equal(starts, 1, 'Nightly ignores inherited module switches');
    for (const channel of ['uitest', 'dev', 'stable'] as const) {
      const input = new PassThrough();
      const service = await startCore({
        input, output: new PassThrough(), userHome, channel,
        home: join(root, channel, 'home'), dataDirectory: join(root, channel, 'data'),
        modules: [probe], log: msg => logs.push(msg), exit: () => {},
      });
      input.end();
      await service.closed;
      assert.equal(starts, { uitest: 1, dev: 2, stable: 3 }[channel], channel);
    }
    delete process.env.WIVYN_CHANNEL;
    const input = new PassThrough();
    const service = await startCore({
      input, output: new PassThrough(), userHome, modules: [probe], log: msg => logs.push(msg), exit: () => {},
    });
    input.end();
    await service.closed;
    assert.equal(starts, 4);
    assert.equal(JSON.parse(await readFile(join(root, 'data', '.channel.json'), 'utf8')).channel, 'dev');
    await assert.rejects(stat(join(userHome, '.wivyn')), { code: 'ENOENT' });
  } finally {
    process.chdir(originalCwd);
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    }
    await rm(root, { recursive: true, force: true });
  }
});
