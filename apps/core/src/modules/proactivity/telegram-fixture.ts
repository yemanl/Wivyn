import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';

type SentTelegram = { chatId: string; text: string };

export async function startConfigurableTelegram(
  expectedToken: string,
  shouldFailChat: (chatId: string) => boolean = () => false,
) {
  const sent: SentTelegram[] = [];
  const server: Server = createServer(async (req, res) => {
    const url = req.url ?? '';
    const prefix = `/bot${expectedToken}/`;
    if (!url.startsWith(prefix)) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, description: 'unauthorized' }));
      return;
    }
    const method = url.slice(prefix.length).split('?')[0];
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    if (method === 'getMe') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result: { id: 1, is_bot: true, username: 'wivyn_fix_bot' } }));
      return;
    }
    if (method === 'getUpdates') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result: [] }));
      return;
    }
    if (method === 'sendMessage') {
      const chatId = String(body.chat_id ?? '');
      if (shouldFailChat(chatId)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, description: 'simulated_telegram_error' }));
        return;
      }
      sent.push({ chatId, text: String(body.text ?? '') });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result: { message_id: sent.length } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, result: true }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    sent,
    async close() {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}
