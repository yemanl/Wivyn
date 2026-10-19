import { test, expect } from './fixtures.js';
import { startEngine } from '../../apps/engine/src/server.js';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';

async function send(page: Page, message: string) {
  const id = (await page.evaluate(() => window.wivyn.getConversation())).snapshot.conversationId;
  const requestId = await page.evaluate(async ({ id, message }) => {
    const requestId = crypto.randomUUID();
    await window.wivyn.submitMessage({ schemaVersion: 1, conversationId: id, requestId: requestId as import('@wivyn/contracts').Submission['requestId'], message });
    return requestId;
  }, { id, message });
  await expect.poll(() => page.evaluate(async ({ id, requestId }) => (await window.wivyn.getConversation(id)).snapshot.requests.find(r => r.requestId === requestId)?.outcome.status, { id, requestId })).toBe('answered');
  return page.evaluate(async ({ id, requestId }) => {
    const outcome = (await window.wivyn.getConversation(id)).snapshot.requests.find(r => r.requestId === requestId)!.outcome;
    return outcome.status === 'answered' ? JSON.parse(outcome.answer) : null;
  }, { id, requestId });
}
async function enableMcp(page: Page, beforeEnable?: () => Promise<void>) {
  await page.getByRole('button', { name: 'Skills & actions' }).click();
  if (beforeEnable) await beforeEnable();
  const manager = page.getByRole('region', { name: 'Local MCP servers' });
  await manager.getByRole('button', { name: 'Enable trusted server' }).click();
  await manager.getByRole('button', { name: 'Connect', exact: true }).click();
  await manager.getByRole('button', { name: 'Enable vetted read-only tool fixture_read' }).click();
  await expect(manager.getByRole('button', { name: 'Disable tool fixture_read' })).toBeEnabled();
  await page.getByRole('button', { name: 'Back to conversation' }).click();
}

test('Web: opt-in, native metadata, private targets/redirect, revocation and sticky restart privacy', async ({ desktop }) => {
  desktop.mode('execution');
  let { page } = await desktop.launch();
  expect((await send(page, 'Search Web')).offered).not.toContain('web_search');
  await desktop.stop();
  ({ page } = await desktop.launch({ execution: true }));
  const search = await send(page, 'Search Web');
  expect(search.results[0]).toMatchObject({ untrusted: true, provider: 'offline', sources: [{ citation: 'S1', url: 'http://news.acme.org/source', title: 'Synthetic source' }] });
  const fetched = await send(page, 'Fetch http://news.acme.org/source');
  expect(fetched.results[0].text).toContain('SYNTHETIC_WEB_FACT_73');
  expect(fetched.results[0].source).toMatchObject({ citation: 'S1', url: 'http://news.acme.org/source' });
  expect((await send(page, 'Fetch http://127.0.0.1/secret')).results[0].error).toBe('url_denied');
  expect((await send(page, 'Fetch http://news.acme.org/redirect')).results[0].error).toBe('url_denied');
  await page.getByRole('button', { name: 'Skills & actions' }).click();
  await page.getByRole('button', { name: 'Revoke Web access' }).click();
  await expect(page.getByRole('button', { name: 'Enable configured Web access' })).toBeVisible();
  await desktop.capture('web-revoked-private');
  await page.getByRole('button', { name: 'Back to conversation' }).click();
  expect((await send(page, 'Search Web')).results[0].error).toBe('disabled');
  await desktop.stop();
  ({ page } = await desktop.launch({ keyless: true }));
  expect((await page.evaluate(() => window.wivyn.getConversation())).snapshot.requests.some(r => r.outcome.status === 'answered' && r.outcome.answer.includes('SYNTHETIC_WEB_FACT_73'))).toBe(true);
  await desktop.stop();
  await expect(startEngine({ port: 0, dataDirectory: desktop.directory })).rejects.toThrow(/private Engine IPC/);
});

test('MCP: manual trust/connect/tool consent, changed tools, environment, disconnect and sticky restart', async ({ desktop }) => {
  desktop.mode('execution');
  let { page } = await desktop.launch({ execution: true, mcp: true });
  const configRoot = dirname(desktop.directory);
  expect((await page.evaluate(() => window.wivyn.execution.mcp.snapshot())).servers[0]!.status).toBe('disabled');
  await enableMcp(page);
  const result = await send(page, 'Read MCP');
  expect(result.results[1].content[0].text).toBe('SYNTHETIC_MCP_FACT_81');
  await writeFile(join(configRoot, 'mcp-control.json'), '{"env":true}');
  const env = JSON.parse((await send(page, 'MCP environment')).results[1].content[0].text);
  expect(Object.keys(env).every(k => ['LANG', 'LC_ALL', 'TZ', '__CF_USER_TEXT_ENCODING'].includes(k))).toBe(true);
  expect(JSON.stringify(env)).not.toContain('offline-fixture-key');
  const approved = result.results[0].tools[0];
  const unauthorized = { serverId: approved.serverId, toolIdentity: '0'.repeat(64), arguments: { text: 'unauthorized' } };
  expect((await send(page, 'MCP raw ' + JSON.stringify(unauthorized))).results[0].error).toBe('tool_denied');
  await writeFile(join(configRoot, 'mcp-control.json'), '{"changed":true}');
  expect((await send(page, 'MCP raw ' + JSON.stringify({ serverId: approved.serverId, toolIdentity: approved.toolIdentity, arguments: { text: 'changed' } }))).results[0].error).toBe('identity_changed');
  expect((await send(page, 'Read MCP')).results[0].tools).toEqual([]);
  await page.evaluate(async () => {
    const s = (await window.wivyn.execution.mcp.snapshot()).servers[0]!;
    await window.wivyn.execution.mcp.disconnect({ serverId: s.id, identity: s.identity });
  });
  await desktop.capture('mcp-disconnected');
  const calls = await readFile(join(configRoot, 'mcp-calls.txt'), 'utf8');
  await desktop.stop();
  ({ page } = await desktop.launch({ execution: true, mcp: true }));
  const server = (await page.evaluate(() => window.wivyn.execution.mcp.snapshot())).servers[0]!;
  expect(server.status).toBe('disconnected'); expect(server.enabled).toBe(true); expect(server.tools).toEqual([]);
  expect(await readFile(join(configRoot, 'mcp-calls.txt'), 'utf8')).toBe(calls);
  expect(approved.toolIdentity).toMatch(/^[a-f0-9]{64}$/);
  await desktop.stop();
  await expect(startEngine({ port: 0, dataDirectory: desktop.directory })).rejects.toThrow(/private Engine IPC/);
});

test('Tasks: create/switch, duplicate/cancel, full restart and unavailable provider', async ({ desktop }) => {
  desktop.mode('hold');
  let { page } = await desktop.launch();
  const origin = (await page.evaluate(() => window.wivyn.getConversation())).snapshot.conversationId;
  await page.getByRole('button', { name: 'Skills & actions' }).click();
  await page.getByLabel('Task instructions').fill('Independent synthetic work');
  await page.getByRole('button', { name: 'Review task' }).click();
  await page.getByRole('button', { name: 'Confirm and create task' }).click();
  await expect(page.getByRole('list', { name: 'Task summaries' })).toContainText('running');
  const [task] = await page.evaluate(id => window.wivyn.execution.tasks.list(id), origin);
  expect(await page.evaluate(input => window.wivyn.execution.tasks.create(input), { taskId: task!.taskId, requestId: task!.requestId, conversationId: origin, content: task!.content })).toMatchObject({ taskId: task!.taskId });
  expect((await page.evaluate(() => window.wivyn.listConversations())).conversations).toHaveLength(1);
  await page.getByRole('button', { name: 'Back to conversation' }).click();
  await page.getByRole('button', { name: 'New conversation' }).click();
  await expect.poll(() => page.evaluate(() => window.wivyn.listConversations().then(list => list.selectedConversationId))).not.toBe(origin);
  const other = (await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId!;
  expect(other).not.toBe(origin);
  expect(await page.evaluate(id => window.wivyn.execution.tasks.list(id), other)).toEqual([]);
  await desktop.capture('task-independent-chat');
  await desktop.stop();
  desktop.mode('answer');
  ({ page } = await desktop.launch());
  await expect.poll(() => page.evaluate(binding => window.wivyn.execution.tasks.get(binding).then(t => t.status), { taskId: task!.taskId, conversationId: origin })).toBe('completed');
  const recovered = await page.evaluate(binding => window.wivyn.execution.tasks.get(binding), { taskId: task!.taskId, conversationId: origin });
  expect(recovered.answer).toBe('Deterministic Pi Durable answer.');
  expect((await page.evaluate(id => window.wivyn.getConversation(id), origin)).snapshot.requests).toEqual([]);
  await desktop.stop();
  ({ page } = await desktop.launch({ keyless: true }));
  const queued = await page.evaluate(async id => window.wivyn.execution.tasks.create({ taskId: crypto.randomUUID(), requestId: crypto.randomUUID(), conversationId: id, content: 'Provider unavailable task' }), origin);
  expect(queued.status).toBe('queued'); expect(queued.reason).toBe('provider_unavailable');
  expect((await page.evaluate(binding => window.wivyn.execution.tasks.cancel(binding), { taskId: queued.taskId, conversationId: origin })).status).toBe('cancelled');
  await desktop.stop();
  await expect(startEngine({ port: 0, dataDirectory: desktop.directory })).rejects.toThrow(/private Engine IPC/);
});

test('Combined task: real Web/MCP research, committed report and exact owner Action approval', async ({ desktop }) => {
  desktop.mode('execution');
  const { page } = await desktop.launch({ execution: true, mcp: true, workspace: true });
  await enableMcp(page, async () => {
    // Establish configuration before the later MCP grant so this journey also
    // detects accidental selection of newly discovered authority.
    await expect(page.getByRole('form', { name: 'Configure task', exact: true }).getByRole('checkbox')).toHaveCount(2);
  });
  const origin = (await page.evaluate(() => window.wivyn.getConversation())).snapshot.conversationId;
  await page.getByRole('button', { name: 'Skills & actions' }).click();
  const config = page.getByRole('form', { name: 'Configure task', exact: true });
  await config.getByRole('button', { name: 'Refresh task capabilities', exact: true }).click();
  await expect(config.getByRole('checkbox')).toHaveCount(3);
  const capabilities = await page.evaluate(() => window.wivyn.proactive.capabilities());
  const mcp = capabilities.find(c => c.label === 'Synthetic reader: fixture_read');
  expect(mcp).toBeDefined();
  const selectedMcp = config.getByRole('checkbox', { name: `${mcp!.label} (${mcp!.id})`, exact: true });
  await expect(selectedMcp).not.toBeChecked();
  await selectedMcp.check(); await expect(selectedMcp).toBeChecked();
  await page.getByLabel('Task instructions').fill('Combined research report');
  await page.getByRole('button', { name: 'Review task' }).click();
  await expect(page.getByRole('list', { name: 'Ordered reviewed capabilities', exact: true }).getByRole('listitem')).toHaveText(
    [...capabilities].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0).map(c => `${c.label} (${c.id})`));
  await page.getByRole('button', { name: 'Confirm and create task' }).click();
  await page.getByRole('button', { name: 'View committed result' }).click();
  await expect(page.getByRole('region', { name: 'Committed task result' })).toContainText('SYNTHETIC_WEB_FACT_73');
  const tasks = await page.evaluate(id => window.wivyn.execution.tasks.list(id), origin);
  expect(tasks).toHaveLength(1); expect(tasks[0]!.status).toBe('completed');
  const review = page.getByRole('region', { name: 'Review file action' });
  await expect(review).toContainText('SYNTHETIC_WEB_FACT_73 + SYNTHETIC_MCP_FACT_81');
  const file = join(dirname(desktop.directory), 'workspace/research.txt');
  await expect(readFile(file)).rejects.toThrow();
  await desktop.capture('combined-exact-owner-review');
  await review.getByRole('button', { name: 'Approve exact change' }).click();
  await expect(review.getByRole('status')).toHaveText('applied');
  expect(await readFile(file, 'utf8')).toBe('SYNTHETIC_WEB_FACT_73 + SYNTHETIC_MCP_FACT_81');
  expect((await page.evaluate(id => window.wivyn.getConversation(id), origin)).snapshot.requests).toEqual([]);
  await desktop.capture('combined-approved-report');
});


test('Tasks/MCP: interrupted ambiguous native call is attention after full restart and never reconnected or repeated', async ({ desktop }) => {
  desktop.mode('execution');
  let { page } = await desktop.launch({ execution: true, mcp: true });
  await enableMcp(page);
  await writeFile(join(dirname(desktop.directory), 'mcp-control.json'), '{"hang":true}');
  const origin = (await page.evaluate(() => window.wivyn.getConversation())).snapshot.conversationId;
  const task = await page.evaluate(id => window.wivyn.execution.tasks.create({ taskId: crypto.randomUUID(), requestId: crypto.randomUUID(), conversationId: id, content: 'Read MCP' }), origin);
  const callLog = join(dirname(desktop.directory), 'mcp-calls.txt');
  await expect.poll(() => readFile(callLog, 'utf8')).toBe('call\n');
  await desktop.stop();
  ({ page } = await desktop.launch({ execution: true, mcp: true }));
  const recovered = await page.evaluate(binding => window.wivyn.execution.tasks.get(binding), { conversationId: origin, taskId: task.taskId });
  expect(recovered.status).toBe('needs_attention'); expect(recovered.answer).toBeNull();
  expect((await page.evaluate(() => window.wivyn.execution.mcp.snapshot())).servers[0]!.status).toBe('disconnected');
  expect(await readFile(callLog, 'utf8')).toBe('call\n');
  await page.getByRole('button', { name: 'Skills & actions' }).click();
  await expect(page.getByRole('list', { name: 'Task summaries' })).toContainText('needs attention');
  await desktop.capture('ambiguous-mcp-task-quarantined');
});
