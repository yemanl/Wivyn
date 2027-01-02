import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { effectOf, type ModuleTool } from '../../runtime/module.js';
import { LspManager, type ServerSpec } from './lsp-manager.js';
import { createLspTool, wrapFileWriteWithDiagnostics } from './lsp-tool.js';

/** Minimal stdio LSP server written in plain Node for fast, deterministic tests. */
const MOCK_LSP_SERVER = `
const { fileURLToPath } = require('node:url');
let buf = Buffer.alloc(0);

function send(msg) {
  const body = Buffer.from(JSON.stringify(msg), 'utf8');
  process.stdout.write('Content-Length: ' + body.length + '\\r\\n\\r\\n');
  process.stdout.write(body);
}

function publishDiagnostics(uri, text) {
  const diagnostics = [];
  const lines = text.split('\\n');
  lines.forEach((line, idx) => {
    const errCol = line.indexOf('BAD_TYPE');
    if (errCol !== -1) {
      diagnostics.push({
        range: { start: { line: idx, character: errCol }, end: { line: idx, character: errCol + 8 } },
        severity: 1,
        code: 2322,
        source: 'mock-ts',
        message: "Type 'BAD_TYPE' is not assignable.",
      });
    }
    const warnCol = line.indexOf('WARN_OLD');
    if (warnCol !== -1) {
      diagnostics.push({
        range: { start: { line: idx, character: warnCol }, end: { line: idx, character: warnCol + 8 } },
        severity: 2,
        code: 6133,
        source: 'mock-ts',
        message: 'Unused old warning.',
      });
    }
    const newWarnCol = line.indexOf('WARN_NEW');
    if (newWarnCol !== -1) {
      diagnostics.push({
        range: { start: { line: idx, character: newWarnCol }, end: { line: idx, character: newWarnCol + 8 } },
        severity: 2,
        code: 6134,
        source: 'mock-ts',
        message: 'Newly introduced warning.',
      });
    }
  });
  send({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri, diagnostics } });
}

function handle(msg) {
  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        capabilities: {
          textDocumentSync: 1,
          definitionProvider: true,
          referencesProvider: true,
          documentSymbolProvider: true,
        },
      },
    });
    return;
  }
  if (msg.method === 'shutdown') {
    send({ jsonrpc: '2.0', id: msg.id, result: null });
    return;
  }
  if (msg.method === 'exit') {
    process.exit(0);
  }
  if (msg.method === 'textDocument/didOpen') {
    publishDiagnostics(msg.params.textDocument.uri, msg.params.textDocument.text);
    return;
  }
  if (msg.method === 'textDocument/didChange') {
    const text = msg.params.contentChanges[0]?.text ?? '';
    publishDiagnostics(msg.params.textDocument.uri, text);
    return;
  }
  if (msg.method === 'textDocument/definition') {
    const { textDocument, position } = msg.params;
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: [{
        uri: textDocument.uri,
        range: { start: { line: 0, character: position.character }, end: { line: 0, character: position.character + 5 } },
      }],
    });
    return;
  }
  if (msg.method === 'textDocument/references') {
    const { textDocument } = msg.params;
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: [
        { uri: textDocument.uri, range: { start: { line: 0, character: 9 }, end: { line: 0, character: 14 } } },
        { uri: textDocument.uri, range: { start: { line: 2, character: 6 }, end: { line: 2, character: 11 } } },
      ],
    });
    return;
  }
  if (msg.method === 'textDocument/documentSymbol') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: [
        {
          name: 'greet',
          kind: 12,
          range: { start: { line: 0, character: 0 }, end: { line: 1, character: 1 } },
          selectionRange: { start: { line: 0, character: 9 }, end: { line: 0, character: 14 } },
        },
      ],
    });
  }
}

process.stdin.on('data', chunk => {
  buf = Buffer.concat([buf, chunk]);
  while (true) {
    const idx = buf.indexOf('\\r\\n\\r\\n');
    if (idx === -1) return;
    const header = buf.subarray(0, idx).toString('ascii');
    const m = /Content-Length:\\s*(\\d+)/i.exec(header);
    if (!m) { buf = buf.subarray(idx + 4); continue; }
    const len = Number(m[1]);
    if (buf.length < idx + 4 + len) return;
    const body = buf.subarray(idx + 4, idx + 4 + len).toString('utf8');
    buf = buf.subarray(idx + 4 + len);
    handle(JSON.parse(body));
  }
});
`;

function firstText(res: { output?: readonly { type: string; text?: string }[] }): string {
  return res.output?.[0]?.text ?? '';
}

test('lsp tool is explore-safe and supports definition, references, symbols, diagnostics and post-edit delta', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-lsp-'));
  const serverScript = join(root, 'mock-lsp.cjs');
  const project = join(root, 'proj');
  await mkdir(project);
  await writeFile(serverScript, MOCK_LSP_SERVER, 'utf8');
  await writeFile(join(project, 'tsconfig.json'), '{}', 'utf8');
  const sampleFile = join(project, 'app.ts');
  await writeFile(sampleFile, 'function greet(name: string) {\n  return name;\n}\nconst x = greet("hi"); // WARN_OLD\n', 'utf8');
  await writeFile(join(project, 'README.md'), '# hello\n', 'utf8');

  const specs: ServerSpec[] = [{
    id: 'mock-ts',
    displayName: 'Mock TypeScript',
    extensions: ['.ts'],
    binaries: [process.execPath],
    args: [serverScript],
    rootMarkers: ['tsconfig.json'],
    languageId: () => 'typescript',
  }];

  const manager = new LspManager({ specs, postEditTimeoutMs: 2000 });
  const lspTool = createLspTool(manager);
  const api = { env: { cwd: project } } as never;

  try {
    assert.equal(effectOf(lspTool), 'none');
    assert.equal(lspTool.waitsOnOwner, undefined);

    const other = join(root, 'other');
    await mkdir(other);
    await writeFile(join(other, 'tsconfig.json'), '{}');
    await writeFile(join(other, 'app.ts'), 'export const separate = true;');
    const [first, second] = await Promise.all([
      manager.lookupClient(sampleFile, project),
      manager.lookupClient(join(other, 'app.ts'), other),
    ]);
    assert.equal(first.status, 'ready');
    assert.equal(second.status, 'ready');
    assert.notEqual(first.client, second.client, 'different project roots require separate LSP instances');
    assert.deepEqual([first.root, second.root], [project, other]);

    // Unsupported extension degrades gracefully
    const unsupported = await lspTool.execute({ action: 'symbols', path: 'README.md' }, api, {} as never);
    assert.match(firstText(unsupported), /No language server is configured/);

    // Definition using `symbol` instead of explicit `character`
    const def = await lspTool.execute({ action: 'definition', path: 'app.ts', line: 4, symbol: 'greet' }, api, {} as never);
    assert.match(firstText(def), /app\.ts:1:11: function greet/);

    // References
    const refs = await lspTool.execute({ action: 'references', path: 'app.ts', line: 4, symbol: 'greet' }, api, {} as never);
    const refsText = firstText(refs);
    assert.match(refsText, /app\.ts:1:10:/);
    assert.match(refsText, /app\.ts:3:7:/);

    // Document symbols
    const syms = await lspTool.execute({ action: 'symbols', path: 'app.ts' }, api, {} as never);
    assert.equal(firstText(syms), 'Function greet (L1-L2)');

    // Explicit diagnostics
    const diags = await lspTool.execute({ action: 'diagnostics', path: 'app.ts' }, api, {} as never);
    assert.match(firstText(diags), /warning \[mock-ts\/6133\] app\.ts:4:/);

    // Post-edit diagnostics wrapper: introduces an error + a new warning while keeping old warning
    const fakeEdit: ModuleTool = {
      name: 'edit',
      description: 'Edit file',
      parameters: {},
      effect: 'files',
      async execute(args: unknown) {
        const { path, nextContent } = args as { path: string; nextContent: string };
        await writeFile(join(project, path), nextContent, 'utf8');
        return { output: [{ type: 'text', text: `Successfully replaced 1 block(s) in ${path}.` }] };
      },
    } as unknown as ModuleTool;

    const wrappedEdit = wrapFileWriteWithDiagnostics(fakeEdit, manager);
    assert.equal(wrappedEdit.effect, 'files');

    const badRes = await wrappedEdit.execute(
      { path: 'app.ts', nextContent: 'const a: BAD_TYPE = 1;\n// WARN_OLD\n// WARN_NEW\n' },
      api,
      {} as never,
    );
    const badText = firstText(badRes);
    assert.match(badText, /LSP diagnostics for app\.ts \(1 error, 1 new warning\):/);
    assert.match(badText, /error \[mock-ts\/2322\] L1:10:/);
    assert.match(badText, /warning \[mock-ts\/6134\] L3:4:/);
    assert.doesNotMatch(badText, /6133/, 'pre-existing warning should not clutter delta');

    // Clean edit produces no diagnostics noise
    const cleanRes = await wrappedEdit.execute(
      { path: 'app.ts', nextContent: 'export const ok = 42;\n' },
      api,
      {} as never,
    );
    assert.equal(firstText(cleanRes), 'Successfully replaced 1 block(s) in app.ts.');
  } finally {
    await manager.closeAll();
    await rm(root, { recursive: true, force: true });
  }
});

test('missing LSP binary surfaces install hint once per project, re-probes after install, and respects lsp.json', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-lsp-mgmt-'));
  const home = join(root, 'home');
  const project = join(root, 'rust-proj');
  const fakeBin = join(root, 'fake-rust-analyzer');
  await mkdir(home);
  await mkdir(project);
  await writeFile(join(project, 'Cargo.toml'), '[package]\nname = "demo"\n', 'utf8');
  await writeFile(join(project, 'main.rs'), 'fn main() {}\n', 'utf8');
  await writeFile(join(project, 'app.zig'), 'pub fn main() void {}\n', 'utf8');
  await writeFile(join(project, 'build.zig'), '', 'utf8');

  const specs: ServerSpec[] = [{
    id: 'rust',
    displayName: 'Rust',
    extensions: ['.rs'],
    binaries: [fakeBin],
    args: [],
    rootMarkers: ['Cargo.toml'],
    installHint: 'rustup component add rust-analyzer',
    languageId: () => 'rust',
  }];

  const manager = new LspManager({ home, specs, postEditTimeoutMs: 2000 });
  const lspTool = createLspTool(manager);
  const api = { env: { cwd: project } } as never;

  try {
    // Explicit lsp call reports missing binary and install hint
    const missingExplicit = await lspTool.execute({ action: 'symbols', path: 'main.rs' }, api, {} as never);
    assert.match(firstText(missingExplicit), /Rust language server.*not installed/);
    assert.match(firstText(missingExplicit), /rustup component add rust-analyzer/);

    // Post-edit hint fires once per project and stays silent on subsequent edits
    const firstHint = await manager.diagnosticsAfterWrite('main.rs', project);
    assert.match(firstHint ?? '', /ask_owner/);
    const secondHint = await manager.diagnosticsAfterWrite('main.rs', project);
    assert.equal(secondHint, null);

    // Installing the binary mid-session is discovered immediately without restarting LspManager
    const wrapperScript = `#!/bin/sh\nexec "${process.execPath}" "${join(root, 'mock-lsp.cjs')}"\n`;
    await writeFile(join(root, 'mock-lsp.cjs'), MOCK_LSP_SERVER, 'utf8');
    await writeFile(fakeBin, wrapperScript, 'utf8');
    await chmod(fakeBin, 0o755);

    const symsAfterInstall = await lspTool.execute({ action: 'symbols', path: 'main.rs' }, api, {} as never);
    assert.equal(firstText(symsAfterInstall), 'Function greet (L1-L2)');

    // status() reports the running instance as active, and stopServer() transitions it back to ready
    const activeOverview = await manager.status();
    const rustActive = activeOverview.servers.find(s => s.id === 'rust');
    assert.equal(rustActive?.status, 'active');
    assert.equal(rustActive?.instances.length, 1);
    assert.equal(rustActive?.instances[0]?.openedDocs, 1);

    const afterStop = await manager.stopServer('rust', project);
    assert.equal(afterStop.servers.find(s => s.id === 'rust')?.status, 'ready');
    assert.equal(afterStop.servers.find(s => s.id === 'rust')?.instances.length, 0);

    // setEnabled(false) persists disabled state to lsp.json without marking built-in servers as custom
    const afterDisable = await manager.setEnabled('rust', false);
    const disabledBuiltIn = afterDisable.servers.find(s => s.id === 'rust');
    assert.equal(disabledBuiltIn?.status, 'disabled');
    assert.equal(disabledBuiltIn?.custom, false);
    const afterReenable = await manager.setEnabled('rust', true);
    assert.equal(afterReenable.servers.find(s => s.id === 'rust')?.status, 'ready');
    assert.equal(afterReenable.servers.find(s => s.id === 'rust')?.custom, false);

    // Custom ~/.wivyn/lsp.json can add a new language server and disable an existing one
    await writeFile(join(home, 'lsp.json'), JSON.stringify({
      servers: {
        rust: { disabled: true },
        zig: {
          displayName: 'Zig',
          extensions: ['.zig'],
          command: fakeBin,
          rootMarkers: ['build.zig'],
          languageId: 'zig',
        },
      },
    }), 'utf8');

    const overviewWithCustom = await manager.status();
    assert.equal(overviewWithCustom.servers.find(s => s.id === 'rust')?.custom, false);
    assert.equal(overviewWithCustom.servers.find(s => s.id === 'zig')?.custom, true);

    const disabledRust = await lspTool.execute({ action: 'symbols', path: 'main.rs' }, api, {} as never);
    assert.match(firstText(disabledRust), /No language server is configured/);

    const customZig = await lspTool.execute({ action: 'symbols', path: 'app.zig' }, api, {} as never);
    assert.equal(firstText(customZig), 'Function greet (L1-L2)');
  } finally {
    await manager.closeAll();
    await rm(root, { recursive: true, force: true });
  }
});

test('all built-in LSP presets expose pure shell-runnable installCommand without parenthetical prose', async () => {
  const manager = new LspManager();
  try {
    const overview = await manager.status();
    for (const server of overview.servers) {
      assert.ok(server.installCommand && server.installCommand.length > 0, `Missing installCommand for ${server.id}`);
      assert.doesNotMatch(server.installCommand, /\(or\b/i, `installCommand for ${server.id} must not contain prose alternatives`);
      assert.doesNotMatch(server.installCommand, /[()]/, `installCommand for ${server.id} must be directly pasteable into shell`);
    }
  } finally {
    await manager.closeAll();
  }
});
