import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { NoticeSchema, SubmissionSchema, type Notice } from '@wivyn/protocol';
import { gateway, openCore, settled, streamed, toolCalls, until, type TestCore } from '../../testing/core.js';

type Body = { messages: { role: string; content: unknown }[] };

const lastUser = (body: Body) => JSON.stringify([...body.messages].reverse().find(message => message.role === 'user')?.content ?? '');
const answered = (body: Body) => body.messages.at(-1)?.role === 'tool';
const notices = (core: TestCore): Notice[] =>
  core.events.filter(event => event.module === 'notifications' && event.event === 'posted').map(event => NoticeSchema.parse(event.payload));

test('turns announce completed, failed, waiting_ask and plan_ready once each about the root conversation, and a stopped turn nothing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-notifications-'));
  const server = await gateway(async (body: Body, response) => {
    const asked = lastUser(body);
    if (asked.includes('FAIL')) {
      response.writeHead(401, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: { message: 'invalid api key' } }));
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (answered(body) || asked.includes('DONE')) response.end(streamed('Done.'));
    else if (asked.includes('ASK')) response.end(toolCalls({ id: `call_ask_${randomUUID().slice(0, 8)}`, name: 'ask_owner', arguments: { question: 'Which one?' } }));
    else if (asked.includes('PLAN')) response.end(toolCalls({ id: 'call_plan', name: 'plan_ready', arguments: { plan: '只改一个文件。', steps: ['改它'] } }));
  });
  const core = await openCore(root, { env: server.env() });
  const send = async (conversationId: string, message: string) => {
    const requestId = randomUUID();
    await core.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId, message }));
    return requestId;
  };
  const waitingAsk = async (conversationId: string) => {
    let callId = '';
    await until(async () => {
      const item = [...(await core.conversations.snapshot({ conversationId })).items].reverse().find(entry => entry.type === 'tool' && entry.name === 'ask_owner');
      callId = item?.type === 'tool' && (item.status === 'pending' || item.status === 'running') ? item.callId : '';
      return Boolean(callId) && notices(core).some(notice => notice.eventId === `waiting_ask:${callId}`);
    }, 'ask_owner was not announced as waiting');
    return callId;
  };
  try {
    const conversationId = await core.root();

    const done = await send(conversationId, 'DONE');
    await settled(core, conversationId);
    await until(() => notices(core).length === 1, 'completed turn was not announced');
    const [completed] = notices(core);
    assert.deepEqual({ ...completed, durationMs: undefined }, { eventId: `completed:${done}`, conversationId, requestId: done, kind: 'completed', durationMs: undefined });
    assert.ok(completed!.durationMs! >= 0);

    const failing = await send(conversationId, 'FAIL');
    await settled(core, conversationId);
    await until(() => notices(core).some(notice => notice.kind === 'failed'), 'failed turn was not announced');
    assert.deepEqual(notices(core).at(-1)!.eventId, `failed:${failing}`);

    // An ask is announced while it waits; the turn it ends is announced again only once answered.
    const asking = await send(conversationId, 'ASK');
    const callId = await waitingAsk(conversationId);
    assert.deepEqual(notices(core).at(-1), { eventId: `waiting_ask:${callId}`, conversationId, requestId: asking, kind: 'waiting_ask' });
    assert.ok(!notices(core).some(notice => notice.eventId === `completed:${asking}`), 'not completed while it waits');
    await core.ask.answer({ conversationId, callId, answer: '第一个' });
    await settled(core, conversationId);
    await until(() => notices(core).some(notice => notice.eventId === `completed:${asking}`), 'answered turn was not announced');

    // A stopped turn is not worth a notification, even the ask it was waiting on is not announced again.
    const stopping = await send(conversationId, 'ASK');
    await waitingAsk(conversationId);
    const before = notices(core).length;
    await core.conversations.cancel({ conversationId, requestId: stopping });
    await settled(core, conversationId);
    // Settling is announced after the run leaves the task graph, a moment after the snapshot says so.
    await pause(400);
    assert.equal(notices(core).length, before, 'nothing for a stopped turn');

    // A plan handed in is announced as such, and the turn it ends is not also announced as completed.
    await core.plan.set({ conversationId, on: true });
    const planning = await send(conversationId, 'PLAN');
    await settled(core, conversationId);
    await until(() => notices(core).some(notice => notice.eventId === `plan_ready:${planning}`), 'plan was not announced');
    assert.ok(!notices(core).some(notice => notice.eventId === `completed:${planning}`), 'a plan is not also completed');

    assert.equal(new Set(notices(core).map(notice => notice.eventId)).size, notices(core).length, 'each announced once');
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
