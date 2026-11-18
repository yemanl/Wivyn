import { randomUUID } from 'node:crypto';
import { SubmissionSchema, AskArgumentsSchema, type Snapshot } from '@wivyn/protocol';
import { type TestCore } from '../../apps/core/src/testing/core.js';

export class MindClock {
  constructor(private time = Date.UTC(2026, 10, 14, 12)) {}
  readonly now = () => this.time;
  advance(milliseconds: number) {
    if (!Number.isSafeInteger(milliseconds) || milliseconds < 0) throw new Error('Clock advances must be nonnegative integer milliseconds.');
    this.time += milliseconds;
  }
}

/** A future worker drains only work whose deadline is due according to ctx.now(). */
export type DueQueue = { drainDue(): Promise<number> };
export type OwnerStep =
  | { action: 'new'; window: string }
  | { action: 'select'; window: string }
  | { action: 'attach'; window: string; conversationId: string }
  | { action: 'say'; text: string; files?: string[]; answers?: readonly string[]; language?: 'zh' | 'en' }
  | { action: 'advance'; milliseconds: number };

export const neutralAnswers = {
  zh: '请根据已有信息自行决定。',
  en: 'Please decide based on the information already provided.',
} as const;
export type OwnerWait = { timeoutMs?: number; pollMs?: number; check?: () => void };

export class ScriptedOwner {
  private readonly windows = new Map<string, string>();
  private selected: string | undefined;
  readonly snapshots: Snapshot[] = [];
  readonly followUps: { requestId: string; callId: string; scripted: boolean; answered: boolean }[] = [];
  constructor(readonly core: TestCore, readonly clock?: MindClock, private readonly queues: readonly DueQueue[] = [], private readonly wait: OwnerWait = {}) {}

  async settle(conversationId: string, requestId: string, step: Extract<OwnerStep, { action: 'say' }>) {
    const end = Date.now() + (this.wait.timeoutMs ?? 10_000), answered = new Set<string>();
    let count = 0;
    while (true) {
      this.wait.check?.();
      const snapshot = await this.core.conversations.snapshot({ conversationId });
      const turn = snapshot.turns.find(row => row.requestId === requestId);
      if (turn && turn.status !== 'pending') {
        if (turn.status !== 'answered') throw Error('foreground_' + turn.status);
        return snapshot;
      }
      const tools = snapshot.items.filter(item => item.requestId === requestId && item.type === 'tool' && ['pending', 'running'].includes(item.status));
      for (const item of tools) {
        if (item.type !== 'tool' || item.name !== 'ask_owner' || answered.has(item.callId)) continue;
        const args = AskArgumentsSchema.parse(item.arguments);
        const scripted = step.answers?.[count];
        const answer = scripted ?? neutralAnswers[step.language ?? (/\p{Script=Han}/u.test(step.text) ? 'zh' : 'en')];
        let observation = this.followUps.find(row => row.requestId === requestId && row.callId === item.callId);
        if (!observation) { observation = { requestId, callId: item.callId, scripted: scripted !== undefined, answered: false }; this.followUps.push(observation); }
        if (args.allowText === false && args.options && !args.options.some(option => option.label === answer)) throw Error('foreground_wait_ask_requires_scripted_option');
        try { await this.core.ask.answer({ conversationId, callId: item.callId, answer }); }
        catch (error) {
          if (error instanceof Error && error.message.includes('unknown_ask')) continue;
          throw error;
        }
        answered.add(item.callId); count++;
        observation.answered = true;
      }
      if (Date.now() >= end) {
        await this.core.conversations.cancel({ conversationId, requestId });
        throw Error('foreground_timeout:' + (tools.length ? tools.map(item => item.type === 'tool' ? item.name : '').join(',') : 'model_or_scheduler'));
      }
      await new Promise(resolve => setTimeout(resolve, this.wait.pollMs ?? 25));
    }
  }

  async drain() {
    for (let pass = 0; pass < 10_000; pass++) {
      let processed = 0;
      for (const queue of this.queues) processed += await queue.drainDue();
      if (processed === 0) return;
    }
    throw new Error('Due queues did not become idle.');
  }

  async run(script: readonly OwnerStep[]) {
    for (const step of script) {
      switch (step.action) {
        case 'new': {
          if (this.windows.has(step.window)) throw new Error('Window already exists: ' + step.window);
          const entry = await this.core.conversations.create({ conversationId: randomUUID() });
          this.windows.set(step.window, entry.conversationId);
          this.selected = entry.conversationId;
          await this.core.conversations.select({ conversationId: entry.conversationId });
          break;
        }
        case 'attach': {
          if (this.windows.has(step.window)) throw new Error('Window already exists: ' + step.window);
          await this.core.conversations.select({ conversationId: step.conversationId });
          this.windows.set(step.window, step.conversationId);
          this.selected = step.conversationId;
          break;
        }
        case 'select': {
          const conversationId = this.windows.get(step.window);
          if (!conversationId) throw new Error('Unknown window: ' + step.window);
          await this.core.conversations.select({ conversationId });
          this.selected = conversationId;
          break;
        }
        case 'say': {
          if (!this.selected) throw new Error('Open a window before speaking.');
          const requestId = randomUUID();
          await this.core.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId: this.selected, requestId, message: step.text, ...(step.files ? { files: step.files } : {}) }));
          this.snapshots.push(await this.settle(this.selected, requestId, step));
          await this.drain();
          break;
        }
        case 'advance':
          if (!this.clock) throw new Error('This script requires an injected clock.');
          this.clock.advance(step.milliseconds);
          await this.drain();
          break;
      }
    }
    return this.snapshots;
  }
}
