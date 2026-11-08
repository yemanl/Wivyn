import assert from 'node:assert/strict';
import test from 'node:test';
import { ConversationIdSchema, type PlanState } from '@wivyn/accord';
import type { ToolItem } from '@/trace/describe';
import { noticeOf, planOf, startable } from './plan';

const conversationId = ConversationIdSchema.parse('0b5c4c7e-5a8f-4b55-9a52-1c1f3f0d2c11');
const item = (raw: Partial<ToolItem> = {}): ToolItem => ({
  seq: 3, type: 'tool', requestId: null, live: false, callId: 'call_plan', name: 'plan_ready', status: 'done', output: '', truncated: false,
  details: null, contentType: 'text', arguments: { plan: '只改 `src/words.ts`。', steps: ['读 countWords', '跑测试'] }, ...raw,
});
const planning: PlanState = { conversationId, on: true, ready: 'call_plan' };

test('a plan_ready call is a plan once its arguments are whole', () => {
  assert.deepEqual(planOf(item()), { plan: '只改 `src/words.ts`。', steps: ['读 countWords', '跑测试'] });
  assert.equal(planOf(item({ arguments: { plan: '只改' } })), null, 'steps still streaming');
  assert.equal(planOf(item({ arguments: { plan: '', steps: ['a'] } })), null);
});

test('only the last plan handed in, while planning and after its turn, can be started', () => {
  assert.equal(startable(planning, item(), 'answered'), true);
  assert.equal(startable(planning, item(), 'pending'), false, 'its turn is still running');
  assert.equal(startable(planning, item(), null), false);
  assert.equal(startable({ ...planning, ready: 'call_newer' }, item(), 'answered'), false, 'a newer plan replaced it');
  assert.equal(startable({ ...planning, on: false, ready: null }, item(), 'answered'), false, 'planning is off: it was started');
  assert.equal(startable(null, item(), 'answered'), false, 'the state is not read yet');
  assert.equal(startable(planning, item({ status: 'error' }), 'answered'), false);
});

test('a busy conversation says to wait for the turn', () => {
  assert.equal(noticeOf(new Error('conversation_busy')), 'Wivyn 还在回答，这一轮结束后再切换。');
  assert.equal(noticeOf(new Error('runtime_unavailable')), '没能切换规划，可以再试一次。');
});
