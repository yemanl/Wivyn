import { gateway, streamed } from '../../apps/core/src/testing/core.js';
import { emptyMindReply } from '../../apps/core/src/testing/mind-replies.js';

export type ReplayReply = string | { json: unknown };

export async function replayModel(replies: Readonly<Record<string, readonly ReplayReply[]>>, { emptyMind = false }: { emptyMind?: boolean } = {}) {
  const pending = new Map(Object.entries(replies).map(([model, items]) => [model, [...items]]));
  const requests: { model: string; messages: { role: string; content: unknown }[] }[] = [];
  const failures: string[] = [];
  const server = await gateway((body, response) => {
    requests.push(structuredClone(body));
    if (emptyMind && body.model === 'mind') {
      const answer = emptyMindReply(body.messages[0]?.content);
      if (answer === undefined) { failures.push('Unexpected mind prompt'); response.writeHead(500); response.end('{}'); return; }
      response.writeHead(200, { 'Content-Type': 'text/event-stream' }); response.end(streamed(answer)); return;
    }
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
