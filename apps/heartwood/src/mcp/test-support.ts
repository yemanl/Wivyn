import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpService } from './service.js';
import { initialSettings, type McpSettings, type McpSettingsPort } from './settings.js';
export async function fixture(persistence?: McpSettingsPort) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'wivyn-mcp-')));
  const control = join(directory, 'control.json'); const calls = join(directory, 'calls.txt'); const pid = join(directory, 'pid');
  await writeFile(control, '{}'); await writeFile(calls, ''); await writeFile(calls + '.list', '');
  let settings = initialSettings();
  const port = persistence ?? { async load() { return structuredClone(settings); }, async save(value: McpSettings) { settings = structuredClone(value); } };
  const config = { id: 'fixture', label: 'Fixture', executable: await realpath(process.execPath), args: [fileURLToPath(new URL('./fixture-server.mjs', import.meta.url)), control, calls, pid], cwd: directory, env: { LANG: 'C' } };
  // Argument files must exist for identity binding; mutable fixture control files are deliberately relative.
  config.args = [config.args[0]!, 'control.json', 'calls.txt', 'pid'];
  const open = () => McpService.open([config], port, ['SYNTHETIC_SECRET']);
  const service = await open();
  const first = (await service.snapshot()).servers[0]!;
  const connection = { serverId: first.id, identity: first.identity };
  async function enable(target = service) {
    await target.setServer({ ...connection, enabled: true });
    const snapshot = await target.connect(connection);
    assert.equal(snapshot.servers[0]!.status, 'connected', JSON.stringify(snapshot));
    const tool = snapshot.servers[0]!.tools[0]!;
    await target.setTool({ ...connection, toolIdentity: tool.identity, enabled: true, vettedReadOnly: true });
    return { serverId: first.id, toolIdentity: tool.identity, arguments: { text: 'hello' } };
  }
  return { directory, config, service, port, open, connection, enable,
    mode: (value: object) => writeFile(control, JSON.stringify(value)),
    count: async () => (await readFile(calls, 'utf8')).split('\n').filter(Boolean).length,
    listCount: async () => (await readFile(calls + '.list', 'utf8')).split('\n').filter(Boolean).length,
    pid: async () => Number(await readFile(pid, 'utf8')),
    cleanup: async () => { await service.close(); await rm(directory, { recursive: true, force: true }); } };
}
