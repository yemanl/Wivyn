import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { FileSkill, LspOverview, McpServer, PluginInfo } from '@wivyn/protocol';
import { openRuntime } from '../../runtime/runtime.js';
import mcpModule from '../mcp/index.js';
import skillsModule from '../skills/index.js';
import toolsModule from '../tools/index.js';
import pluginsModule from './index.js';
import { extractRootDomain, pickBestIcon } from '../../runtime/brand-icons.js';
import { expandPluginVars } from './manifest.js';

test('icon helpers extract registrable root domain and prefer raster icons', () => {
  assert.equal(extractRootDomain('https://mcp.linear.app/mcp'), 'linear.app');
  assert.equal(extractRootDomain('https://api.figma.com/v1/mcp'), 'figma.com');
  assert.equal(extractRootDomain('http://127.0.0.1:3000/mcp'), null);

  assert.equal(
    pickBestIcon([
      { src: 'https://example.com/logo.svg', mimeType: 'image/svg+xml' },
      { src: 'https://example.com/logo.png', mimeType: 'image/png' },
    ]),
    'https://example.com/logo.png',
  );
});

test('expandPluginVars substitutes Claude and Wivyn plugin variables and user_config', () => {
  const expanded = expandPluginVars(
    'root=${CLAUDE_PLUGIN_ROOT} data=${CLAUDE_PLUGIN_DATA} key=${user_config.api_token}',
    {
      pluginRoot: '/plugins/demo',
      pluginData: '/data/demo',
      userConfig: { api_token: 'tok-123' },
    },
  );
  assert.equal(expanded, 'root=/plugins/demo data=/data/demo key=tok-123');
});

test('Claude Code-compatible plugin installs, hot-loads skills/MCP/LSP with official icon, toggles, and removes cleanly', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-plugins-test-'));
  const home = join(root, 'home');
  const srcPlugin = join(root, 'acme-plugin');
  await mkdir(join(srcPlugin, '.claude-plugin'), { recursive: true });
  await mkdir(join(srcPlugin, 'skills', 'deploy'), { recursive: true });
  await mkdir(join(srcPlugin, 'commands'), { recursive: true });

  // Minimal valid 1x1 PNG header bytes for official icon test
  const pngBytes = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00,
    0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  ]);
  await writeFile(join(srcPlugin, 'icon.png'), pngBytes);

  const control = join(root, 'control.json');
  const calls = join(root, 'calls');
  const pid = join(root, 'pid');
  await writeFile(control, JSON.stringify({ paging: true }));
  const mcpFixture = join(import.meta.dirname, '../../testing/mcp-server.mjs');

  await writeFile(
    join(srcPlugin, '.claude-plugin', 'plugin.json'),
    JSON.stringify({
      name: 'acme',
      displayName: 'Acme Tools',
      version: '1.2.3',
      description: 'Acme workflow bundle',
      icon: './icon.png',
      userConfig: {
        endpoint: { type: 'string', title: 'Endpoint', default: 'https://acme.test' },
        secret: { type: 'string', title: 'Secret', sensitive: true },
      },
    }),
  );

  await writeFile(
    join(srcPlugin, 'skills', 'deploy', 'SKILL.md'),
    `---
name: deploy
description: Deploy with Acme from \${CLAUDE_PLUGIN_ROOT}
---
Use endpoint \${user_config.endpoint} and root \${CLAUDE_PLUGIN_ROOT}.
`,
  );

  await writeFile(
    join(srcPlugin, 'commands', 'status.md'),
    `---
description: Check Acme status
---
Run status check.
`,
  );

  await writeFile(
    join(srcPlugin, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        acme_mcp: {
          command: process.execPath,
          args: [mcpFixture, control, calls, pid],
        },
      },
    }),
  );

  await writeFile(
    join(srcPlugin, '.lsp.json'),
    JSON.stringify({
      'acme-lang': {
        command: 'acme-lsp-nonexistent',
        extensionToLanguage: { '.acme': 'acme' },
      },
    }),
  );

  const host = await openRuntime({
    home,
    dataDirectory: join(root, 'data'),
    modules: [pluginsModule, toolsModule, mcpModule, skillsModule],
  });

  try {
    // 1. Install by symlink to verify remove only unlinks symlink and never deletes original folder
    const installed = (await host.call({
      module: 'plugins',
      method: 'install',
      input: { source: srcPlugin, mode: 'symlink' },
    })) as PluginInfo;

    assert.equal(installed.id, 'acme');
    assert.equal(installed.displayName, 'Acme Tools');
    assert.equal(installed.enabled, true);
    assert.ok(installed.icon?.endsWith('icon.png'));
    assert.deepEqual(installed.components.skills, ['acme:deploy']);
    assert.deepEqual(installed.components.commands, ['acme:status']);
    assert.deepEqual(installed.components.mcpServers, ['acme_mcp']);
    assert.deepEqual(installed.components.lspServers, ['acme-lang']);

    // 2. Skills & Commands merged with provenance and icon
    const skillList = (await host.call({ module: 'skills', method: 'list', input: {} })) as FileSkill[];
    const deploySkill = skillList.find(s => s.name === 'acme:deploy');
    assert.ok(deploySkill);
    assert.equal(deploySkill.plugin, 'acme');
    assert.ok(deploySkill.icon?.endsWith('icon.png'));

    const deployRead = (await host.call({
      module: 'skills',
      method: 'read',
      input: { name: 'acme:deploy' },
    })) as FileSkill;
    assert.match(deployRead.instructions ?? '', /Use endpoint https:\/\/acme\.test/);

    // 3. MCP hot-connected with provenance and plugin icon
    const mcpList = (await host.call({ module: 'mcp', method: 'list', input: {} })) as McpServer[];
    const acmeMcp = mcpList.find(s => s.name === 'acme_mcp');
    assert.ok(acmeMcp);
    assert.equal(acmeMcp.status, 'connected');
    assert.equal(acmeMcp.tools, 2);
    assert.equal(acmeMcp.plugin, 'acme');
    assert.ok(acmeMcp.icon?.endsWith('icon.png'));

    // 4. LSP merged with provenance
    const lspOverview = (await host.call({ module: 'tools', method: 'lspStatus', input: {} })) as LspOverview;
    const acmeLsp = lspOverview.servers.find(s => s.id === 'acme-lang');
    assert.ok(acmeLsp);
    assert.equal(acmeLsp.plugin, 'acme');
    assert.deepEqual(acmeLsp.extensions, ['.acme']);

    // 5. Update userConfig (sensitive value masked in list, expanded in instructions)
    const configured = (await host.call({
      module: 'plugins',
      method: 'updateConfig',
      input: { id: 'acme', values: { endpoint: 'https://prod.acme.test', secret: 's3cr3t' } },
    })) as PluginInfo;
    const secretField = configured.userConfig.find(f => f.key === 'secret');
    assert.equal(secretField?.isSet, true);
    assert.equal(secretField?.value, undefined);

    const updatedRead = (await host.call({
      module: 'skills',
      method: 'read',
      input: { name: 'acme:deploy' },
    })) as FileSkill;
    assert.match(updatedRead.instructions ?? '', /https:\/\/prod\.acme\.test/);

    // 6. Disable plugin -> skills, MCP, and LSP immediately disappear
    await host.call({ module: 'plugins', method: 'setEnabled', input: { id: 'acme', enabled: false } });
    assert.equal(
      ((await host.call({ module: 'skills', method: 'list', input: {} })) as FileSkill[]).length,
      0,
    );
    assert.equal(((await host.call({ module: 'mcp', method: 'list', input: {} })) as McpServer[]).length, 0);
    const lspAfterDisable = (await host.call({
      module: 'tools',
      method: 'lspStatus',
      input: {},
    })) as LspOverview;
    assert.equal(
      lspAfterDisable.servers.find(s => s.id === 'acme-lang'),
      undefined,
    );

    // 7. Remove plugin -> symlink removed, original source directory untouched
    const removed = (await host.call({ module: 'plugins', method: 'remove', input: { id: 'acme' } })) as {
      removed: boolean;
    };
    assert.equal(removed.removed, true);
    assert.equal((await stat(srcPlugin)).isDirectory(), true);
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});
