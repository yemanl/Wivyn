import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createClient, type ModuleEvent, readEvent } from '@wivyn/protocol';
import { channels as protocolChannels } from '@wivyn/protocol';
import { BACKGROUND_CONTEXT, defineModule, type ModuleContext } from '../../runtime/module.js';
import { openRuntime } from '../../runtime/runtime.js';
import { automationsModule } from '../automations/index.js';
import { proactivityModule } from '../proactivity/index.js';
import scheduleModule from '../schedule/index.js';
import { renderChannelsSection } from './commands.js';
import { channelsModule } from './index.js';
import { chunkTelegramText, redactTelegramToken, type TelegramUpdate } from './telegram.js';

function msgUpdate(
  id: number,
  chatId: number,
  text: string,
  from: { id: number; first_name?: string; last_name?: string } = { id: 1 },
): TelegramUpdate {
  return { update_id: id, message: { message_id: id, chat: { id: chatId }, from, text } };
}

async function startMockTelegramServer(opts: {
  expectedToken: string;
  botUsername?: string;
  holdEmptyPollMs?: number;
}) {
  const botUsername = opts.botUsername ?? 'wivyn_test_bot';
  const holdMs = opts.holdEmptyPollMs ?? 200;
  const queue: TelegramUpdate[] = [];
  const sentMessages: Array<{ chatId: string; text: string }> = [];
  const sentActions: Array<{ chatId: string; action: string }> = [];
  const pendingPolls = new Set<() => void>();
  const pollStartWaiters = new Set<() => void>();
  const stats = { getMeCalls: 0, getUpdatesCalls: 0, activePollAborted: false };
  const flushPolls = () => {
    for (const wake of pendingPolls) wake();
    pendingPolls.clear();
  };
  const readJson = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    return chunks.length
      ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>)
      : {};
  };
  const sendJson = (res: ServerResponse, status: number, body: unknown) => {
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  const server = createServer(async (req, res) => {
    const match = /^\/bot([^/]+)\/([A-Za-z0-9_]+)$/.exec(req.url ?? '');
    if (!match) return sendJson(res, 404, { ok: false, error_code: 404, description: 'Not Found' });
    const [, token, method] = match;
    if (token !== opts.expectedToken) {
      return sendJson(res, 401, { ok: false, error_code: 401, description: `Unauthorized /bot${token}` });
    }
    const body = await readJson(req);

    if (method === 'getMe') {
      stats.getMeCalls += 1;
      return sendJson(res, 200, { ok: true, result: { id: 999, is_bot: true, username: botUsername } });
    }
    if (method === 'getUpdates') {
      stats.getUpdatesCalls += 1;
      for (const w of pollStartWaiters) w();
      pollStartWaiters.clear();
      const offset = typeof body.offset === 'number' ? body.offset : 0;
      const drain = () => {
        const eligible = queue.filter(u => u.update_id >= offset);
        queue.length = 0;
        return eligible;
      };
      const immediate = drain();
      if (immediate.length > 0) return sendJson(res, 200, { ok: true, result: immediate });
      await new Promise<void>(resolve => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          pendingPolls.delete(done);
          res.off('close', onClose);
          resolve();
        };
        const onClose = () => {
          if (!res.writableEnded) stats.activePollAborted = true;
          done();
        };
        const timer = setTimeout(done, holdMs);
        timer.unref();
        pendingPolls.add(done);
        res.on('close', onClose);
      });
      return sendJson(res, 200, { ok: true, result: drain() });
    }
    if (method === 'sendMessage') {
      const chatId = String(body.chat_id ?? '');
      const text = String(body.text ?? '');
      sentMessages.push({ chatId, text });
      return sendJson(res, 200, {
        ok: true,
        result: { message_id: sentMessages.length, chat: { id: chatId }, text },
      });
    }
    if (method === 'sendChatAction') {
      sentActions.push({ chatId: String(body.chat_id ?? ''), action: String(body.action ?? '') });
      return sendJson(res, 200, { ok: true, result: true });
    }
    return sendJson(res, 404, { ok: false, error_code: 404, description: `Unknown ${method}` });
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    sentMessages,
    sentActions,
    stats,
    enqueueUpdate: (update: TelegramUpdate) => {
      queue.push(update);
      flushPolls();
    },
    waitForPollStart: () =>
      stats.getUpdatesCalls > 0
        ? Promise.resolve()
        : new Promise<void>(resolve => {
            pollStartWaiters.add(resolve);
          }),
    close: async () => {
      flushPolls();
      server.closeAllConnections?.();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

async function waitUntil(predicate: () => boolean, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  assert.fail(`Condition not met within ${timeoutMs}ms`);
}

function makeClient(host: Awaited<ReturnType<typeof openRuntime>>) {
  return createClient(protocolChannels, () => ({
    call: (module, method, input) => host.call({ module, method, input }),
    on: () => () => {},
  }));
}

test('chunkTelegramText splits under 3900 chars safely and redactTelegramToken hides secrets', () => {
  assert.deepEqual(chunkTelegramText(''), []);
  assert.deepEqual(chunkTelegramText('hello', 3_900), ['hello']);

  const [a, b, c] = ['A'.repeat(2_500), 'B'.repeat(2_500), 'C'.repeat(2_500)];
  assert.deepEqual(chunkTelegramText(`${a}\n\n${b}\n\n${c}`, 3_900), [a, b, c]);

  const emojis = '🎉'.repeat(10);
  const emojiChunks = chunkTelegramText(emojis, 5);
  assert.equal(emojiChunks.join(''), emojis);
  for (const part of emojiChunks) assert.ok(part.length <= 5);

  const token = '123456:SECRET_TOKEN_ABC';
  const redacted = redactTelegramToken(`Failed https://api.telegram.org/bot${token}/getMe (${token})`, token);
  assert.ok(!redacted.includes(token) && redacted.includes('/bot[REDACTED]/getMe'));
});

test('secret hygiene, 0o600 persistence, testConnection, and disconnect never expose botToken', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-chan-sec-'));
  const home = join(root, 'home');
  const token = '998877:SUPER_SECRET_BOT_TOKEN';
  const events: ModuleEvent[] = [];
  const mock = await startMockTelegramServer({ expectedToken: token, botUsername: 'wivyn_sec_bot' });
  let host = await openRuntime({
    home,
    dataDirectory: join(root, 'data'),
    onEvent: e => events.push(e),
    modules: [channelsModule({ pollTimeoutSeconds: 0, initialBackoffMs: 25 })],
  });

  try {
    const client = makeClient(host);
    const initial = await client.status({});
    assert.equal(initial.tokenConfigured, false);

    const badToken = '111111:WRONG_SECRET_TOKEN';
    const badRes = await client.testConnection({ botToken: badToken, apiBaseUrl: mock.baseUrl });
    assert.equal(badRes.ok, false);
    assert.ok(badRes.error && !badRes.error.includes(badToken));

    const configured = await client.configure({ enabled: true, botToken: token, apiBaseUrl: mock.baseUrl });
    assert.equal(configured.enabled, true);
    assert.equal(configured.tokenConfigured, true);
    assert.equal(configured.apiBaseUrl, mock.baseUrl);

    const configPath = join(home, 'channels.json');
    assert.equal((await stat(configPath)).mode & 0o777, 0o600);
    assert.ok((await readFile(configPath, 'utf8')).includes(token));

    await waitUntil(() => mock.stats.getMeCalls >= 1 && mock.stats.getUpdatesCalls >= 1);
    const live = await client.status({});
    assert.equal(live.connected, true);
    assert.equal(live.botUsername, 'wivyn_sec_bot');
    assert.equal(live.apiBaseUrl, mock.baseUrl);

    // Clearing apiBaseUrl via empty string or null resets to default (null)
    const clearedUrl = await client.configure({ apiBaseUrl: '' });
    assert.equal(clearedUrl.apiBaseUrl, null);
    await client.configure({ apiBaseUrl: mock.baseUrl });

    const okTest = await client.testConnection({});
    assert.equal(okTest.ok, true);
    assert.ok(!JSON.stringify({ initial, configured, live, okTest, events }).includes(token));

    const disconnected = await client.disconnect({});
    assert.equal(disconnected.enabled, false);
    assert.equal(disconnected.connected, false);
    assert.equal(disconnected.lastPollAt, null);

    // Re-enabling verifies connectivity via getMe() immediately instead of waiting for long poll timeout
    const getMeBeforeReconnect = mock.stats.getMeCalls;
    await client.configure({ enabled: true });
    await waitUntil(() => mock.stats.getMeCalls > getMeBeforeReconnect);
    let reconnected = await client.status({});
    const deadline = Date.now() + 2_000;
    while (!reconnected.connected && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 15));
      reconnected = await client.status({});
    }
    assert.equal(reconnected.connected, true);
    assert.ok(reconnected.lastPollAt !== null);

    await client.disconnect({});

    await host.close();
    host = await openRuntime({
      home,
      dataDirectory: join(root, 'data'),
      modules: [channelsModule({ pollTimeoutSeconds: 0, initialBackoffMs: 25 })],
    });
    const afterRestart = await makeClient(host).status({});
    assert.equal(afterRestart.tokenConfigured, true);
    assert.equal(afterRestart.botUsername, 'wivyn_sec_bot');
  } finally {
    await host.close();
    await mock.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('pairing flow pairs 6-digit code, expires stale codes, and rejects unauthorized chats', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-chan-pair-'));
  const home = join(root, 'home');
  const token = '554433:PAIR_TEST_TOKEN';
  let now = Date.UTC(2026, 10, 25, 10, 0, 0);
  const events: ModuleEvent[] = [];
  const mock = await startMockTelegramServer({ expectedToken: token, holdEmptyPollMs: 120 });
  const host = await openRuntime({
    home,
    dataDirectory: join(root, 'data'),
    now: () => now,
    onEvent: e => events.push(e),
    modules: [channelsModule({ pollTimeoutSeconds: 0, initialBackoffMs: 25 })],
  });

  try {
    const client = makeClient(host);
    await client.configure({ enabled: true, botToken: token, apiBaseUrl: mock.baseUrl });
    await mock.waitForPollStart();

    const session = await client.startPairing({});
    assert.match(session.code, /^\d{6}$/);
    assert.equal(session.expiresAt, new Date(now + 10 * 60_000).toISOString());

    mock.enqueueUpdate(msgUpdate(1, 777001, '/today', { id: 1, first_name: 'Stranger' }));
    mock.enqueueUpdate(msgUpdate(2, 777001, '/pair 000000', { id: 1, first_name: 'Stranger' }));
    await waitUntil(() => mock.sentMessages.length >= 2);
    assert.match(mock.sentMessages[0]!.text, /not paired/i);
    assert.match(mock.sentMessages[1]!.text, /invalid or expired/i);
    assert.ok(!JSON.stringify(mock.sentMessages).includes(session.code));
    assert.equal(events.filter(e => readEvent(protocolChannels, 'incoming', e)).length, 0);

    now += 10 * 60_000 + 1_000;
    mock.enqueueUpdate(msgUpdate(3, 777002, `/pair ${session.code}`, { id: 2 }));
    await waitUntil(() => mock.sentMessages.length >= 3);
    assert.match(mock.sentMessages[2]!.text, /invalid or expired/i);

    const fresh = await client.startPairing({});
    mock.enqueueUpdate(msgUpdate(4, 888999, `/pair ${fresh.code}`, { id: 2 }));
    await waitUntil(() => mock.sentMessages.length >= 4);
    assert.match(mock.sentMessages[3]!.text, /paired/i);

    const status = await client.status({});
    assert.deepEqual(status.allowedChatIds, ['888999']);
    assert.equal(status.pendingPairingCode, null);
    assert.equal((await stat(join(home, 'channels.json'))).mode & 0o777, 0o600);

    // Channels prompt section stays cache-stable and omits transient live connectivity flips.
    const tgConfig = {
      enabled: true,
      botToken: token,
      botUsername: 'wivyn_test_bot',
      allowedChatIds: ['888999'],
      activeConversationId: null,
      apiBaseUrl: null,
      lastUpdateId: null,
    };
    const rendered = renderChannelsSection(tgConfig);
    assert.match(rendered, /Telegram off-desk channel: enabled/);
    assert.doesNotMatch(rendered, /Telegram off-desk channel: connected/);

    const withFeishuEnabled = renderChannelsSection(tgConfig, {
      configured: true,
      enabled: true,
      domain: 'feishu',
      ownerOpenIds: ['ou_1'],
      ownerChatIds: ['oc_dm_1'],
      allowedGroupChatIds: ['oc_grp_1', 'oc_grp_2'],
    });
    assert.match(
      withFeishuEnabled,
      /Feishu off-desk channel: enabled, 1 paired owner\(s\), 1 DM chat\(s\), 2 allowed group\(s\)/,
    );
    assert.match(withFeishuEnabled, /feishu_send/);
    assert.doesNotMatch(withFeishuEnabled, /Feishu off-desk channel: connected/);

    const withFeishuUnpaired = renderChannelsSection(tgConfig, {
      configured: true,
      enabled: true,
      domain: 'feishu',
      ownerOpenIds: [],
      ownerChatIds: [],
      allowedGroupChatIds: [],
    });
    assert.match(withFeishuUnpaired, /Feishu off-desk channel: enabled \(unpaired/);

    const withFeishuDisabled = renderChannelsSection(tgConfig, {
      configured: true,
      enabled: false,
      domain: 'feishu',
      ownerOpenIds: ['ou_1'],
      ownerChatIds: ['oc_dm_1'],
      allowedGroupChatIds: [],
    });
    assert.match(withFeishuDisabled, /Feishu off-desk channel: configured \(disabled\)/);

    const withFeishuUnconfigured = renderChannelsSection(tgConfig, {
      configured: false,
      enabled: false,
      domain: 'feishu',
      ownerOpenIds: [],
      ownerChatIds: [],
      allowedGroupChatIds: [],
    });
    assert.match(withFeishuUnconfigured, /Feishu off-desk channel: not configured\./);
  } finally {
    await host.close();
    await mock.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('owner slash commands (/today, /capture, /status) integrate with schedule module', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-chan-slash-'));
  const token = '665544:SLASH_TEST_TOKEN';
  const now = new Date(2026, 10, 25, 9, 0, 0, 0).getTime();
  let ctx!: ModuleContext;
  const mock = await startMockTelegramServer({ expectedToken: token, holdEmptyPollMs: 120 });
  const host = await openRuntime({
    home: join(root, 'home'),
    dataDirectory: join(root, 'data'),
    now: () => now,
    modules: [
      scheduleModule,
      channelsModule({ pollTimeoutSeconds: 0, initialBackoffMs: 25 }),
      defineModule(c => ({ name: 'probe', start: () => void (ctx = c) })),
    ],
  });

  try {
    ctx.use('schedule').captureItems([
      {
        kind: 'event',
        title: 'Design Critique',
        location: 'Room 402',
        startAt: new Date(2026, 10, 25, 14, 0).toISOString(),
        endAt: new Date(2026, 10, 25, 15, 0).toISOString(),
        source: 'manual',
      },
    ]);
    await makeClient(host).configure({
      enabled: true,
      botToken: token,
      apiBaseUrl: mock.baseUrl,
      allowedChatIds: ['4242'],
    });
    await mock.waitForPollStart();

    mock.enqueueUpdate(msgUpdate(10, 4242, '/today'));
    mock.enqueueUpdate(msgUpdate(11, 4242, '/capture Prepare release checklist'));
    mock.enqueueUpdate(msgUpdate(12, 4242, '/status'));

    await waitUntil(() => mock.sentMessages.length >= 3);
    assert.match(mock.sentMessages[0]!.text, /Design Critique.*Room 402/s);
    assert.match(mock.sentMessages[1]!.text, /Captured: "Prepare release checklist"/);
    const overview = ctx.use('schedule').overview({ days: 1 });
    assert.equal(overview.items.find(i => i.title === 'Prepare release checklist')?.source, 'telegram');
    assert.match(mock.sentMessages[2]!.text, /Wivyn Telegram Status/);
    assert.ok(!mock.sentMessages[2]!.text.includes(token));
  } finally {
    await host.close();
    await mock.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('inbound owner message emits incoming, sends typing, persists conversation, and chunks reply', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-chan-msg-'));
  const token = '776655:MSG_TEST_TOKEN';
  const events: ModuleEvent[] = [];
  const createdIds: string[] = [];
  const submitted: Array<{ conversationId: string; message: string }> = [];
  type FakeConv = {
    messages: Array<{ entry: number; role: 'owner' | 'wivyn'; text: string; at: string }>;
    turns: Array<{ requestId: string; message: string; status: 'pending' | 'answered'; reply?: string }>;
    waiters: Map<string, Promise<{ type: 'input'; status: 'done' }>>;
  };
  const transcripts = new Map<string, FakeConv>();
  const workingListeners = new Set<(id: string, working: boolean) => void>();
  const longReply = ['Paragraph one. ', 'Paragraph two. ', 'Paragraph three. ']
    .map(p => p.repeat(220))
    .join('\n\n');

  const mockConversations = defineModule(() => ({
    name: 'conversations',
    api: {
      list: async () => [...transcripts.keys()].map(conversationId => ({ conversationId })),
      workspaces: async () => [...transcripts.keys()].map(conversationId => ({ conversationId })),
      create: async ({ conversationId }: { conversationId: string }) => {
        createdIds.push(conversationId);
        if (!transcripts.has(conversationId)) {
          transcripts.set(conversationId, { messages: [], turns: [], waiters: new Map() });
        }
        return { conversationId };
      },
      submit: async (input: { requestId: string; conversationId: string; message: string }) => {
        submitted.push({ conversationId: input.conversationId, message: input.message });
        const state = transcripts.get(input.conversationId)!;
        const turn: FakeConv['turns'][number] = {
          requestId: input.requestId,
          message: input.message,
          status: 'pending',
        };
        const at = new Date().toISOString();
        const push = (role: 'owner' | 'wivyn', text: string) =>
          state.messages.push({ entry: state.messages.length + 1, role, text, at });
        state.turns.push(turn);
        push('owner', input.message);
        const reply = submitted.length === 1 ? longReply : `Echo: ${input.message}`;
        state.waiters.set(
          input.requestId,
          new Promise(resolve => {
            setTimeout(() => {
              push('wivyn', reply);
              turn.reply = reply;
              turn.status = 'answered';
              for (const listener of workingListeners) listener(input.conversationId, false);
              resolve({ type: 'input', status: 'done' });
            }, 25);
          }),
        );
        return {
          schemaVersion: 1,
          conversationId: input.conversationId,
          requestId: input.requestId,
          durable: true,
        };
      },
      submission: async (conversationId: string, requestId: string) => {
        const waiter = transcripts.get(conversationId)?.waiters.get(requestId);
        return waiter ? { wait: () => waiter } : undefined;
      },
      requestResult: async (conversationId: string, requestId: string) => {
        const turn = transcripts.get(conversationId)?.turns.find(t => t.requestId === requestId);
        return {
          requestId,
          status: turn?.status ?? 'pending',
          reply: turn?.reply ?? '',
          toolResults: [],
        };
      },
      messages: async (conversationId: string, after?: number) => {
        const state = transcripts.get(conversationId) ?? { messages: [], turns: [], waiters: new Map() };
        return {
          messages: after === undefined ? state.messages : state.messages.filter(m => m.entry > after),
          last: state.messages.at(-1)?.entry ?? after,
        };
      },
      turns: async (conversationId: string) => transcripts.get(conversationId)?.turns ?? [],
      isWorking: () => false,
      onWorking: (listener: (id: string, working: boolean) => void) => {
        workingListeners.add(listener);
        return () => workingListeners.delete(listener);
      },
    },
  }));

  const mock = await startMockTelegramServer({ expectedToken: token, holdEmptyPollMs: 120 });
  const host = await openRuntime({
    home: join(root, 'home'),
    dataDirectory: join(root, 'data'),
    onEvent: e => events.push(e),
    modules: [
      mockConversations,
      channelsModule({
        pollTimeoutSeconds: 0,
        initialBackoffMs: 25,
        replyTimeoutMs: 3_000,
        replyPollIntervalMs: 15,
      }),
    ],
  });

  try {
    const client = makeClient(host);
    await client.configure({
      enabled: true,
      botToken: token,
      apiBaseUrl: mock.baseUrl,
      allowedChatIds: ['9001'],
    });
    await mock.waitForPollStart();

    mock.enqueueUpdate(
      msgUpdate(20, 9001, 'Summarize the architecture in detail', {
        id: 7,
        first_name: 'Yem',
        last_name: 'Chen',
      }),
    );
    await waitUntil(() => mock.sentMessages.length >= 3);

    const incoming = events.flatMap(e => {
      const parsed = readEvent(protocolChannels, 'incoming', e);
      return parsed ? [parsed] : [];
    });
    assert.equal(incoming.length, 1);
    assert.equal(incoming[0]!.senderName, 'Yem Chen');
    assert.ok(mock.sentActions.some(a => a.chatId === '9001' && a.action === 'typing'));
    assert.equal(createdIds.length, 1);
    for (const msg of mock.sentMessages) assert.ok(msg.text.length <= 3_900);
    assert.equal((await client.status({})).activeConversationId, createdIds[0]);

    const priorCount = mock.sentMessages.length;
    mock.enqueueUpdate(msgUpdate(21, 9001, 'Follow up', { id: 7, first_name: 'Yem' }));
    await waitUntil(() => mock.sentMessages.length === priorCount + 1);
    assert.equal(createdIds.length, 1);
    assert.equal(submitted[1]!.conversationId, createdIds[0]);
    assert.equal(mock.sentMessages.at(-1)!.text, 'Echo: Follow up');
  } finally {
    await host.close();
    await mock.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('automation forwarding pushes succeeded/failed runs and stop() aborts active poll cleanly', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-chan-auto-'));
  const token = '887766:AUTO_TEST_TOKEN';
  let ctx!: ModuleContext;
  let shouldFail = false;
  const mock = await startMockTelegramServer({ expectedToken: token, holdEmptyPollMs: 5_000 });
  const host = await openRuntime({
    home: join(root, 'home'),
    dataDirectory: join(root, 'data'),
    modules: [
      defineModule(() => ({
        name: 'conversations',
        api: {
          provenanceOf: async () => ({provenance:'owner',rootConversationId:'root-conv',rootRequestId:'owner-request'}),
          idOf: async () => 'root-conv',
          inputState: async () => ({ root: true }),
          onWorking: () => () => {},
        },
      })),
      automationsModule({
        pollIntervalMs: 0,
        isInQuietHours: () => false,
        agentHandler: async () => {
          if (shouldFail) throw new Error('disk_full');
          return { summary: 'All 42 checks passed' };
        },
      }),
      channelsModule({ pollTimeoutSeconds: 5, initialBackoffMs: 25 }),
      proactivityModule({ pollIntervalMs: 0 }),
      defineModule(c => ({ name: 'probe', start: () => void (ctx = c) })),
    ],
  });

  try {
    const client = makeClient(host);
    await client.configure({
      enabled: true,
      botToken: token,
      apiBaseUrl: mock.baseUrl,
      allowedChatIds: ['5555'],
    });
    ctx.use('proactivity').updatePreferences({
      quietHours: { enabled: false },
      defaultDelivery: 'telegram',
    });
    await mock.waitForPollStart();

    const autoApi = ctx.use('automations');
    const job = autoApi.create({
      name: 'Nightly CI Watchdog',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Check CI status',
      respectQuietHours: false,
    });

    await autoApi.runNow(job.id);
    await waitUntil(() => mock.sentMessages.length >= 1);
    assert.match(
      mock.sentMessages[0]!.text,
      /Automation succeeded.*Nightly CI Watchdog.*All 42 checks passed/s,
    );

    shouldFail = true;
    await autoApi.runNow(job.id);
    await waitUntil(() => mock.sentMessages.length >= 2);
    assert.match(mock.sentMessages[1]!.text, /Automation failed.*disk_full/s);

    ctx.use('proactivity').setOverride({ scopeKind: 'routine', scopeId: job.id, mode: 'muted' });
    shouldFail = false;
    await autoApi.runNow(job.id);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(mock.sentMessages.length, 2);

    const direct = await ctx.use('channels').sendToOwner('Direct ping');
    assert.deepEqual(direct, { sentCount: 1, chatIds: ['5555'] });
    assert.equal(mock.sentMessages.at(-1)!.text, 'Direct ping');

    // Prompt section reflects connected status without volatile timestamps, and deferred telegram_send tool works.
    const channelsExt = host.extension('channels');
    const channelsSection = channelsExt?.sections?.find(s => s.key === 'channels');
    assert.ok(channelsSection, 'channels module must expose channels prompt section');
    const connectedPrompt = await channelsSection.render({} as never, BACKGROUND_CONTEXT);
    assert.ok(
      typeof connectedPrompt === 'string' &&
        connectedPrompt.includes('1 paired chat(s)') &&
        connectedPrompt.includes('telegram_send') &&
        connectedPrompt.includes('/today'),
    );

    const sendTool = channelsExt?.tools?.find(t => t.name === 'telegram_send');
    assert.ok(sendTool && sendTool.deferred === true && sendTool.replay === 'unsafe');
    const sendRes = await sendTool.execute({ text: 'Hello from tool!' }, {} as never, {} as never);
    assert.equal(sendRes.isError, undefined);
    assert.equal(mock.sentMessages.at(-1)!.text, 'Hello from tool!');

    // Disabling channel blocks telegram_send cleanly and updates prompt section.
    await client.configure({ enabled: false });
    const disabledRes = await sendTool.execute({ text: 'Should fail' }, {} as never, {} as never);
    assert.equal(disabledRes.isError, true);
    const disabledPrompt = await channelsSection.render({} as never, BACKGROUND_CONTEXT);
    assert.ok(typeof disabledPrompt === 'string' && disabledPrompt.includes('disabled'));

    // Re-enable before closing so host.close() still verifies aborting an active long poll.
    const prevUpdates = mock.stats.getUpdatesCalls;
    await client.configure({ enabled: true });
    await waitUntil(() => mock.stats.getUpdatesCalls > prevUpdates);

    const stopStart = Date.now();
    await host.close();
    assert.ok(Date.now() - stopStart < 1_500);
    assert.equal(mock.stats.activePollAborted, true);
  } finally {
    await host.close();
    await mock.close();
    await rm(root, { recursive: true, force: true });
  }
});
