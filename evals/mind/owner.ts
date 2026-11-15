import { randomUUID } from 'node:crypto';
import { SubmissionSchema, type Snapshot } from '@wivyn/protocol';
import { settled, type TestCore } from '../../apps/core/src/testing/core.js';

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
  | { action: 'say'; text: string; files?: string[] }
  | { action: 'advance'; milliseconds: number };

export class ScriptedOwner {
  private readonly windows = new Map<string, string>();
  private selected: string | undefined;
  readonly snapshots: Snapshot[] = [];
  constructor(readonly core: TestCore, readonly clock?: MindClock, private readonly queues: readonly DueQueue[] = []) {}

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
          await this.core.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId: this.selected, requestId: randomUUID(), message: step.text, ...(step.files ? { files: step.files } : {}) }));
          this.snapshots.push(await settled(this.core, this.selected));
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
