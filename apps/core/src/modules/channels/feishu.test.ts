import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { gateway, openCore, streamed, toolCalls, until } from '../../testing/core.js';
import type { FeishuClient, FeishuEvent } from './feishu-client.js';
import { attachments, bounded, feishuChunks, feishuId, messageContent, pruneAttachments } from './feishu-message.js';

const png = Buffer.from('89504e470d0a1a0a', 'hex');
const secret = 'fake_test_app_secret';
function event(id: string, text: string, group = false, sender = 'ou_owner'): FeishuEvent {
  return {
    sender: { sender_type: 'user', sender_id: { open_id: sender } },
    message: {
      message_id: id, chat_id: group ? 'oc_group' : 'oc_dm', chat_type: group ? 'group' : 'p2p',
      message_type: 'text', content: JSON.stringify({ text }),
    },
  };
}

test('Feishu pairing, ACLs, isolated group admission, reconnect, replay and owner delivery', async () => {
  const root = await mkdtemp(join(tmpdir(), 'feishu-'));
  const path = join(root, 'sample.png');
  await writeFile(path, png);
  let now = Date.now();
  let receive!: Parameters<FeishuClient['start']>[0];
  let state!: Parameters<FeishuClient['start']>[1];
  let closed = 0;
  const sent: Parameters<FeishuClient['send']>[] = [];
  const prompts: string[] = [];
  const uploads: string[] = [];
  const mock: FeishuClient = {
    async start(r, s) { receive = r; state = s; s('open'); },
    close() { closed++; },
    async send(...args) { sent.push(args); },
    async download() { return Readable.from([png]); },
    async upload(kind, _name, data) { assert.deepEqual(data, png); uploads.push(kind); return kind + '_key'; },
  };
  let round = -1;
  const model = await gateway((body, res) => {
    prompts.push(JSON.stringify(body.messages));
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (round === 0) {
      round++;
      res.end(toolCalls({ id: 'search', name: 'tool_search', arguments: { query: 'feishu' } }));
    } else if (round === 1) {
      round++;
      res.end(toolCalls({ id: 'outbound', name: 'feishu_send', arguments: { text: 'sent', image: path, file: path } }));
    } else res.end(streamed('answer'));
  });
  let ctx!: ModuleContext;
  const open = () => openCore(root, {
    env: model.env(), now: () => now,
    extra: [defineModule(c => ({ name: 'probe', start() { ctx = c; } }))],
    channelOptions: { initialBackoffMs: 5, feishuFactory: async () => ({ ...mock }) },
  });
  let core = await open();
  const ready = () => until(async () => (await core.channels.feishuStatus({})).connected);
  const emit = (item: FeishuEvent) => receive(item, 'ou_bot');
  try {
    await core.channels.configureFeishu({
      enabled: true, appId: 'cli_fake', appSecret: secret, domain: 'lark',
      allowedGroupChatIds: ['oc_group'], proactive: true,
    });
    await ready();
    state('failed');
    await ready();
    assert.equal(closed, 1);
    await emit(event('m1', 'hello'));
    assert.match(sent.at(-1)![2], /pair/);
    assert.equal(sent.at(-1)![3], undefined, 'DM slash/unpaired replies must send as normal bubbles without quote reply');
    const expired = await core.channels.startFeishuPairing({});
    now = Date.parse(expired.expiresAt);
    await emit(event('m2', '/pair ' + expired.code));
    assert.match(sent.at(-1)![2], /expired/);
    assert.equal(sent.at(-1)![3], undefined);
    const pair = await core.channels.startFeishuPairing({});
    await emit(event('m3', '/pair ' + pair.code));
    await emit(event('m4', '/status'));
    assert.match(sent.at(-1)![2], /connected/);
    assert.equal(sent.at(-1)![3], undefined);
    assert.equal(prompts.length, 0);
    const direct = event('m5', 'uniqueDMtext ' + secret);
    await Promise.all([emit(direct), emit(direct)]);
    assert.equal(prompts.length, 1);
    assert.deepEqual(sent.at(-1), ['oc_dm', 'text', 'answer', undefined]);
    assert.match(prompts[0]!, /Feishu off-desk channel: enabled \(Lark\), 1 paired owner\(s\), 1 DM chat\(s\), 1 allowed group\(s\)/);
    assert.match(prompts[0]!, /feishu_send/);
    assert.doesNotMatch(prompts[0]!, /Feishu off-desk channel: connected/);
    assert.equal(prompts[0]!.includes('cli_fake'), false, 'prompt must never leak Feishu appId');
    const status = await core.channels.feishuStatus({});
    assert.ok(status.activeConversationId);
    assert.deepEqual(status.ownerOpenIds, ['ou_owner']);
    assert.ok(!JSON.stringify([status, core.events, prompts]).includes(secret));
    const group = event('m6', '@_user_1 group question', true);
    await emit(event('m7', 'unmentioned', true));
    group.message.mentions = [{ key: '@_user_1', id: { open_id: 'ou_bot' }, name: 'Bot' }];
    const stranger = event('m8', 'stranger', true, 'ou_other');
    stranger.message.mentions = group.message.mentions;
    await emit(stranger);
    const other = event('m9', 'other', true);
    other.message.chat_id = 'oc_other';
    other.message.mentions = group.message.mentions;
    await emit(other);
    assert.equal(sent.length, 5);
    await emit(group);
    assert.deepEqual(sent.at(-1), ['oc_group', 'text', 'answer', 'm6']);
    assert.match(prompts.at(-1)!, /ou_owner.*group question/);
    assert.doesNotMatch(prompts.at(-1)!, /@_user_1|uniqueDMtext /);
    assert.ok((await ctx.use('conversations').list()).some(row => row.conversationId === feishuId('cli_fake', 'oc_group')));
    await core.channels.configure({ enabled: false });
    await core.close();
    core = await open();
    await ready();
    const before = sent.length;
    await emit(group);
    await emit(direct);
    assert.equal(sent.length, before);
    const result = await ctx.use('channels').sendToOwner('🦊'.repeat(4000) + secret);
    assert.equal(result.sentCount, 2);
    assert.ok(!JSON.stringify(sent).includes(secret));
    assert.deepEqual(ctx.use('channels').deliveryTargets?.(), ['feishu:oc_dm']);
    await core.proactivity.updatePreferences({ quietHours: { enabled: false }, defaultDelivery: 'both' });
    const delivery = await ctx.use('proactivity').submit({
      sourceKind: 'system', sourceId: 'notice', dedupKey: 'notice:1', urgency: 'normal',
      title: 'Reminder', body: 'Owner only',
    }).delivery;
    assert.deepEqual(delivery.deliveredChatIds, ['feishu:oc_dm']);
    assert.equal(sent.at(-1)![0], 'oc_dm');
    round = 0;
    await emit(event('m10', 'send attachments'));
    assert.deepEqual(uploads, ['image', 'file']);
    assert.deepEqual(sent.slice(-4).map(s => s[1]), ['text', 'image', 'file', 'text']);
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('Feishu post, images and files use bounded streams and expire in a controlled folder', async () => {
  const root = await mkdtemp(join(tmpdir(), 'feishu-files-'));
  try {
    const folder = join(root, feishuId('app', 'chat', 'resource'));
    const msg = event('resource', '').message;
    const get = (message_type: string, body: object) =>
      messageContent({ ...msg, message_type, content: JSON.stringify(body) }, 'bot')!;
    const rich = get('post', { zh_cn: { title: 'Title', content: [[{ tag: 'text', text: 'body' }, { tag: 'img', image_key: 'img_1' }]] } });
    assert.equal(rich.text, 'Title\nbody');
    assert.deepEqual(rich.resources, get('image', { image_key: 'img_1' }).resources);
    const file = get('file', { file_key: 'file_1', file_name: '../../a.txt' });
    const signal = new AbortController().signal;
    const data = await attachments({ async download(_id, kind) {
      return Readable.from([kind === 'image' ? png : Buffer.from('data')]);
    } }, msg.message_id, [...rich.resources, ...file.resources], folder, signal);
    assert.equal(data.images?.[0]?.mediaType, 'image/png');
    assert.deepEqual(data.files, [join(folder, 'file-a.txt')]);
    assert.equal(await readFile(data.files![0]!, 'utf8'), 'data');
    await pruneAttachments(root, Date.now() + 90_000_000);
    await assert.rejects(readFile(data.files![0]!), /ENOENT/);
    await assert.rejects(bounded(Readable.from([png, png]), 10, signal), /too_large/);
    const text = '中😀"'.repeat(5000);
    assert.equal(feishuChunks(text).join(''), text);
  } finally { await rm(root, { recursive: true, force: true }); }
});
