import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { isExploreSafe, type ModuleTool } from '../../runtime/module.js';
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
    assert.equal(isExploreSafe(lspTool), true);

    // Unsupported extension degrades gracefully
    const unsupported = await lspTool.execute({ action: 'symbols', path: 'README.md' }, api, {} as never);
    assert.match(firstText(unsupported), /No language server is available/);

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
