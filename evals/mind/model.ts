import { gateway, streamed } from '../../apps/core/src/testing/core.js';

export type ReplayReply = string | { json: unknown };

export async function replayModel(replies: Readonly<Record<string, readonly ReplayReply[]>>) {
  const pending = new Map(Object.entries(replies).map(([model, items]) => [model, [...items]]));
  const requests: { model: string; messages: { role: string; content: unknown }[] }[] = [];
  const failures: string[] = [];
  const server = await gateway((body, response) => {
    requests.push(structuredClone(body));
    const answer = pending.get(body.model)?.shift();
    if (answer === undefined) {
      failures.push('Unexpected model request: ' + body.model);
      response.writeHead(500); response.end('{}'); return;
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed(typeof answer === 'string' ? answer : JSON.stringify(answer.json)));
  });
  return {
    ...server,
    requests,
    assertConsumed() {
      const remaining = [...pending.entries()].filter(([, queue]) => queue.length).map(([model, queue]) => model + ': ' + queue.length);
      if (failures.length || remaining.length) throw new Error([...failures, ...remaining].join('; '));
    },
  };
}
