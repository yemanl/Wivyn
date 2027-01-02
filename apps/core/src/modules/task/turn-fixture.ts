import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import { SubmissionSchema } from '@wivyn/protocol';
import { BACKGROUND_CONTEXT, defineModule, type ModuleContext, type ModuleFactory } from '../../runtime/module.js';
import { chunk, gateway, openCore, settled, streamed, toolCalls, until } from '../../testing/core.js';

export async function blockedChild(t: TestContext, cancelInitial = false) {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-turn-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let respond!: (value: string) => void;
  let failure = false;
  let started = false;
  let blocked = true;
  let replyText = 'child reply';
  const results: string[] = [];
  const reports: string[] = [];
  const server = await gateway((body: { messages: { role: string; content: unknown }[] }, response) => {
    response.setHeader('Content-Type', 'text/event-stream');
    const index = body.messages.map(m => m.role).lastIndexOf('user');
    const prompt = JSON.stringify(body.messages[index]?.content);
    const tool = body.messages.slice(index + 1).find(m => m.role === 'tool');
    if (!tool && prompt.includes('start-descendant')) {
      response.end(
        toolCalls({
          id: randomUUID(),
          name: 'spawn_agent',
          arguments: { task_name: 'descendant', message: 'continue', fork_turns: 'none' },
        }),
      );
      return;
    }
    if (prompt.includes('FINAL_ANSWER')) reports.push(prompt);
    else if (prompt.includes('NEW_TASK')) {
      if (blocked) {
        started = true;
        respond = data => response.end(data);
        response.flushHeaders();
        return;
      }
      if (failure) {
        response.writeHead(400);
        response.end('injected child failure');
        return;
      }
      response.end(streamed(replyText));
      return;
    } else if (tool) {
      results.push(String(tool.content));
      if (cancelInitial && prompt.includes('start-worker')) {
        response.flushHeaders();
        return;
      }
    } else if (prompt.includes('start-worker') || prompt.includes('follow-worker')) {
      response.end(
        toolCalls(
          prompt.includes('start-worker')
            ? {
                id: randomUUID(),
                name: 'spawn_agent',
                arguments: { task_name: 'worker', message: 'wait here', fork_turns: 'none' },
              }
            : {
                id: randomUUID(),
                name: 'followup_task',
                arguments: { target: '/root/worker', message: 'additional input' },
              },
        ),
      );
      return;
    }
    response.end(streamed('ok'));
  });
  t.after(() => server.close());
  let ctx!: ModuleContext;
  const capture = defineModule(c => {
    ctx = c;
    return { name: 'capture-turn' };
  });
  let core = await openCore(root, { env: server.env(), extra: [capture] });
  t.after(() => core.close());
  const owner = await core.root();
  async function send(message: string) {
    const requestId = randomUUID();
    await core.conversations.submit(
      SubmissionSchema.parse({ schemaVersion: 1, conversationId: owner, requestId, message }),
    );
    if (cancelInitial && message === 'start-worker') {
      await until(() => started && results.length > 0);
      // Reproduce a legacy cancelled parent with a still-running child for lost-ACK recovery.
      // The current owner cancellation API interrupts the child too.
      await (await ctx.use('conversations').resolve(owner)).abort(BACKGROUND_CONTEXT);
    }
    await settled(core, owner);
    return requestId;
  }
  const initial = await send('start-worker');
  await until(() => started, 'child did not start');
  const agent = () => ctx.use('task').listTasks(owner)[0]!;
  const child = agent().childConversationId!;
  const db = new DatabaseSync(join(root, 'data/modules/task/tasks.sqlite'));
  t.after(() => db.close());
  async function follow() {
    const origin = await send('follow-worker');
    const row = db
      .prepare('SELECT submission_id, message FROM subagent_submissions WHERE parent_request_id=?')
      .get(origin);
    return { origin, requestId: String(row!.submission_id), content: String(row!.message) };
  }
  return {
    agent,
    owner,
    child,
    db,
    results,
    reports,
    send,
    initial,
    follow,
    ctx: () => ctx,
    core: () => core,
    database: () => new DatabaseSync(join(root, 'data/modules/proactivity/proactivity.sqlite')),
    failNext() {
      failure = true;
    },
    setReply(text: string) {
      replyText = text;
    },
    release() {
      blocked = false;
    },
    truncate() {
      blocked = false;
      respond(chunk({ role: 'assistant', content: 'partial' }) + chunk({}, 'length') + 'data: [DONE]\n\n');
    },
    finish(fail: boolean) {
      failure = fail;
      blocked = false;
      respond(toolCalls({ id: randomUUID(), name: 'list_agents', arguments: {} }));
    },
    close: () => core.close(),
    async reopen(ready = true, extra: ModuleFactory = () => ({ name: 'noop' })) {
      core = await openCore(root, { env: ready ? server.env() : {}, extra: [capture, defineModule(extra)] });
    },
  };
}
