import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MessageChannel } from 'node:worker_threads';
import { validateSkillInstructionsReply } from '@wivyn/contracts';
import { openAgent, PrivateTransportRequiredError } from './agent.js';
import { providerFromEnvironment } from './provider.js';
import { createSkillsLoader } from './skills/loader.js';
import { startEngine } from './server.js';
import { skillInstructionsRequest } from './skill-inspection-service.js';

const request = (id: string) => ({ schemaVersion: 9 as const, id: randomUUID(), operation: 'skill_instructions_get' as const, input: { id } });
const header = '---\nname: inspectable\ndescription: Synthetic instructions\n---\n';

test('private connected instruction read delegates to real native settings/loader, remains read-only and survives keyless reopen', async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'wivyn-inspection-')));
  const dataDirectory = join(directory, 'data'), skillsRoot = join(directory, 'skills'), file = join(skillsRoot, 'inspectable/SKILL.md');
  await mkdir(join(skillsRoot, 'inspectable'), { recursive: true });
  const instructions = '中文🙂\n<script>untrusted()</script>\n' + 'Long'.repeat(500);
  await writeFile(file, (header + instructions).replace(/\n/g, '\r\n'));
  let agent = await openAgent({ dataDirectory, skillsRoot, provider: providerFromEnvironment({}) });
  const { port1, port2 } = new MessageChannel();
  port2.on('message', async input => { port2.postMessage(await skillInstructionsRequest(agent.capabilities, input)); });
  const call = (id: string) => new Promise<Awaited<ReturnType<typeof skillInstructionsRequest>>>((resolve, reject) => {
    const input = request(id);
    port1.once('message', reply => { try { resolve(validateSkillInstructionsReply(reply, input)); } catch (error) { reject(error); } });
    port1.postMessage(input);
  });
  try {
    const selected = (await agent.snapshot()).conversationId;
    const skill = (await agent.capabilities.skills()).skills[0]!;
    assert.equal((await call(skill.id)).kind, 'error');
    assert.equal((await call('f'.repeat(64))).kind, 'error');
    await agent.capabilities.setSkill(skill.id, true);
    const before = await agent.snapshot(), settings = await agent.capabilities.skills(), tasks = await agent.execution.tasks.list(selected);
    const read = await call(skill.id); assert.equal(read.kind, 'skill_instructions_get');
    if (read.kind !== 'skill_instructions_get') throw new Error('Expected instruction reply');
    assert.equal(read.value.instructions, instructions); assert.equal(read.value.skill.id, skill.id); assert.equal(read.value.skill.path, 'inspectable/SKILL.md');
    await call(skill.id); await agent.capabilities.skills();
    const after = await agent.snapshot(); assert.deepEqual(after.requests, before.requests); assert.equal(after.conversationId, before.conversationId); assert.deepEqual(await agent.capabilities.skills(), settings); assert.deepEqual(await agent.execution.tasks.list(selected), tasks);
    assert.equal(await readFile(file, 'utf8'), (header + instructions).replace(/\n/g, '\r\n'));
    await agent.close(); agent = await openAgent({ dataDirectory, skillsRoot, provider: providerFromEnvironment({}) });
    assert.equal((await call(skill.id)).kind, 'skill_instructions_get');
    await writeFile(file + '.replacement', header + 'Replacement'); await rename(file + '.replacement', file);
    const replacement = (await agent.capabilities.skills()).skills[0]!;
    assert.notEqual(replacement.id, skill.id); assert.equal(replacement.enabled, false);
    assert.equal((await call(skill.id)).kind, 'error'); assert.equal((await call(replacement.id)).kind, 'error');
    await agent.capabilities.setSkill(replacement.id, true); assert.equal((await call(replacement.id)).kind, 'skill_instructions_get');
    await agent.capabilities.setSkill(replacement.id, false); assert.equal((await call(replacement.id)).kind, 'error');
    await agent.close();
    await assert.rejects(openAgent({ dataDirectory, transport: 'http', provider: providerFromEnvironment({}) }), PrivateTransportRequiredError);
    agent = await openAgent({ dataDirectory, provider: providerFromEnvironment({}) });
    assert.equal((await call(replacement.id)).kind, 'error'); assert.equal(await agent.requiresPrivateTransport(), true);
  } finally { port1.close(); port2.close(); await agent.close(); await rm(directory, { recursive: true, force: true }); }
});

test('service rejects fabricated replies, hides private errors and reports absent runtime safely', async () => {
  const input = request('a'.repeat(64));
  assert.deepEqual(await skillInstructionsRequest(undefined, input), { schemaVersion: 9, id: input.id, kind: 'error', code: 'runtime_unavailable' });
  const error = await skillInstructionsRequest({ async readSkill() { throw new Error('/private/root/diagnostic'); } }, input);
  assert.deepEqual(error, { schemaVersion: 9, id: input.id, kind: 'error', code: 'skill_unavailable' });
  await assert.rejects(skillInstructionsRequest(undefined, { ...input, input: { ...input.input, path: '/private' } }));
  for (const patch of [{ id: 'b'.repeat(64), enabled: true }, { id: input.input.id, enabled: false }]) {
    const reply = await skillInstructionsRequest({ async readSkill() { return { schemaVersion: 1, untrusted: true, skill: { ...patch, name: 'inspectable', description: 'Fixture', path: 'inspectable/SKILL.md' }, instructions: 'Must not be displayed' }; } }, input);
    assert.equal(reply.kind, 'error');
  }

});

test('read service retains actual loader failures for corrupt settings, invalid UTF-8, oversized/changed/missing files without fallback', async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'wivyn-inspection-failures-')));
  const file = join(directory, 'inspectable/SKILL.md'); await mkdir(join(directory, 'inspectable'));
  let saved: unknown = { schemaVersion: 1, enabled: [] };
  const loader = await createSkillsLoader(directory, { async load() { return saved; }, async save(value) { saved = value; } });
  try {
    await writeFile(file, header + 'Initial');
    const skill = (await loader.list()).skills[0]!; await loader.setEnabled(skill.id, true);
    const client = { readSkill: (id: string) => loader.read(id) };
    assert.equal((await skillInstructionsRequest(client, request(skill.id))).kind, 'skill_instructions_get');
    saved = { schemaVersion: 1, enabled: ['corrupt'] };
    assert.equal((await skillInstructionsRequest(client, request(skill.id))).kind, 'error');
    saved = { schemaVersion: 1, enabled: [skill.id] };
    for (const content of [Buffer.concat([Buffer.from(header), Buffer.from([0xff])]), Buffer.from(header + '\u0000')]) {
      await writeFile(file, content);
      // Metadata-only discovery is valid; the exact enabled identity must still
      // fail the existing loader's full-body text validation.
      const invalidText = (await loader.list()).skills[0]!;
      await loader.setEnabled(invalidText.id, true);
      const input = request(invalidText.id);
      assert.deepEqual(await skillInstructionsRequest(client, input), { schemaVersion: 9, id: input.id, kind: 'error', code: 'skill_unavailable' });
    }
    for (const content of [header + 'x'.repeat(16385), header + 'Changed']) {
      await writeFile(file, content);
      const input = request(skill.id);
      assert.deepEqual(await skillInstructionsRequest(client, input), { schemaVersion: 9, id: input.id, kind: 'error', code: 'skill_unavailable' });
    }
    await rm(file);
    assert.equal((await skillInstructionsRequest(client, request(skill.id))).kind, 'error');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('HTTP has no instruction endpoint and the Agent private-read boundary remains enforced', async () => {
  const dataDirectory = await mkdtemp(join(tmpdir(), 'wivyn-inspection-http-'));
  const agent = await openAgent({ dataDirectory, transport: 'http', provider: providerFromEnvironment({}) });
  try {
    await assert.rejects(agent.capabilities.readSkill('a'.repeat(64)), PrivateTransportRequiredError);
    const server = await startEngine({ port: 0, agent });
    try {
      const address = server.address(); assert.ok(address && typeof address !== 'string');
      for (const path of ['/skills', '/skill_instructions_get']) {
        const response: Response = await fetch(`http://127.0.0.1:${address.port}${path}`);
        assert.equal(response.status, 404);
      }
    } finally { await server.shutdown(); }
  } finally { await agent.close(); await rm(dataDirectory, { recursive: true, force: true }); }
});
