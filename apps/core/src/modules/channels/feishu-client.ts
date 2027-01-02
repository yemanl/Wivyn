import type { Readable } from 'node:stream';

export type FeishuEvent = {
  app_id?: string;
  sender: { sender_type: string; is_agent?: boolean; sender_id?: { open_id?: string } };
  message: {
    message_id: string; chat_id: string; chat_type: string; message_type: string; content: string;
    mentions?: { key: string; id: { open_id?: string }; name: string }[];
  };
};
export type MediaKind = 'image' | 'file';
export type FeishuClient = {
  start(receive: (event: FeishuEvent, botId: string) => Promise<void>, state: (status: 'open' | 'reconnecting' | 'failed') => void): Promise<void>;
  close(): void;
  send(chatId: string, kind: 'text' | MediaKind, value: string, replyTo?: string): Promise<void>;
  download(messageId: string, kind: MediaKind, key: string): Promise<Readable>;
  upload(kind: MediaKind, name: string, data: Buffer): Promise<string>;
};
export type FeishuFactory = (credentials: {
  appId: string; appSecret: string; domain: 'feishu' | 'lark';
}) => Promise<FeishuClient>;

// Never pass SDK diagnostics (which may include signed URLs or request bodies) to Core's logs.
const silent = () => {};
const logger = { error: silent, warn: silent, info: silent, debug: silent, trace: silent };

export const createFeishuClient: FeishuFactory = async ({ appId, appSecret, domain }) => {
  const sdk = await import('@larksuiteoapi/node-sdk');
  const settings = { appId, appSecret, domain: domain === 'lark' ? sdk.Domain.Lark : sdk.Domain.Feishu, logger };
  const api = new sdk.Client(settings);
  let ws: InstanceType<typeof sdk.WSClient> | undefined;
  let closed = false;
  return {
    async start(receive, state) {
      const info = await api.request<{ bot?: { open_id?: string } }>({ url: '/open-apis/bot/v3/info', method: 'GET' });
      if (closed) return;
      const bot = info.bot?.open_id;
      if (!bot) throw new Error('feishu_identity_unavailable');
      const dispatcher = new sdk.EventDispatcher({ logger }).register({
        'im.message.receive_v1': async event => {
          // Acknowledge promptly. Model turns can last much longer than the event ACK deadline.
          if (!closed) void receive(event, bot).catch(silent);
        },
      });
      ws = new sdk.WSClient({
        ...settings, autoReconnect: true,
        onReady: () => state('open'), onReconnected: () => state('open'),
        onReconnecting: () => state('reconnecting'), onError: () => state('failed'),
      });
      await ws.start({ eventDispatcher: dispatcher });
    },
    close() { closed = true; ws?.close({ force: true }); },
    async send(chatId, kind, value, replyTo) {
      const content = JSON.stringify({ [kind === 'text' ? 'text' : kind + '_key']: value });
      const data = { msg_type: kind, content };
      const response = replyTo
        ? await api.im.message.reply({ path: { message_id: replyTo }, data })
        : await api.im.message.create({ params: { receive_id_type: 'chat_id' }, data: { ...data, receive_id: chatId } });
      if (response.code !== 0) throw new Error('feishu_send_failed');
    },
    async download(messageId, type, key) {
      const response = await api.im.messageResource.get({ params: { type }, path: { message_id: messageId, file_key: key } });
      return response.getReadableStream();
    },
    async upload(kind, name, data) {
      const key = kind === 'image'
        ? (await api.im.image.create({ data: { image_type: 'message', image: data } }))?.image_key
        : (await api.im.file.create({ data: { file_type: 'stream', file_name: name, file: data } }))?.file_key;
      if (!key) throw new Error('feishu_upload_failed');
      return key;
    },
  };
};
