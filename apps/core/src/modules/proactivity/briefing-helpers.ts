import { createHash } from 'node:crypto';
import type {
  Automation,
  BriefingDigestEntry,
  BriefingKind,
  BriefingNoiseCounters,
  BriefingSections,
} from '@wivyn/protocol';
import { canonical } from '../../runtime/mind-store.js';
import { type Recipient, sanitizeOutreachText } from './policy.js';
import type { Route } from './schema.js';

export function sha256Hex(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

export function isBoundedDeactivationReason(reason: string | null | undefined): boolean {
  if (!reason) return false;
  return reason === 'expired' || reason === 'max_runs_reached' || reason.startsWith('until_');
}

export function routineDeactivationState(a: Automation): string {
  if (a.enabled || !isBoundedDeactivationReason(a.disabledReason)) return '';
  return `${a.disabledReason}|${a.disabledAt ?? ''}`;
}

export function briefingTitle(kind: BriefingKind): string {
  if (kind === 'morning') return 'Morning Briefing';
  if (kind === 'evening') return 'Evening Briefing';
  return 'Briefing';
}

export function renderBriefingTextUncapped(kind: BriefingKind, sections: BriefingSections): string {
  const lines: string[] = [`# ${briefingTitle(kind)}`];

  if (sections.digestItems.length > 0) {
    lines.push('', '## Digest');
    const grouped = new Map<string, BriefingDigestEntry[]>();
    for (const item of sections.digestItems) {
      const group = item.topic ?? item.sourceKind;
      const list = grouped.get(group) ?? [];
      list.push(item);
      grouped.set(group, list);
    }
    for (const [group, items] of grouped) {
      lines.push(`### ${group}`);
      for (const item of items) {
        const snippet = item.summary && item.summary !== item.title ? `: ${item.summary}` : '';
        lines.push(`- ${item.title}${snippet}`);
      }
    }
  }

  if (sections.taskChanges.length > 0) {
    lines.push('', '## Background Tasks');
    for (const task of sections.taskChanges) {
      const detail = [task.summary, task.error]
        .filter(Boolean)
        .map(value => ` — ${value}`)
        .join('');
      lines.push(`- [${task.status}] ${task.description}${detail}`);
    }
  }

  if (sections.routineRuns.length > 0 || sections.routineDeactivations.length > 0) {
    lines.push('', '## Routines');
    for (const run of sections.routineRuns) {
      const detail = [run.summary, run.error]
        .filter(Boolean)
        .map(value => ` — ${value}`)
        .join('');
      lines.push(`- [${run.status}] ${run.automationName}${detail}`);
    }
    for (const deact of sections.routineDeactivations) {
      lines.push(`- [deactivated: ${deact.disabledReason}] ${deact.automationName}`);
    }
  }

  if (sections.workstreams.length > 0 || sections.memoryFacts.length > 0) {
    lines.push('', '## Memory & Workstreams');
    for (const ws of sections.workstreams) {
      const summary = [ws.goal, ws.summary].filter(Boolean).join(' — ');
      const suffix = summary ? ` — ${summary}` : '';
      lines.push(`- [${ws.lifecycleStatus}] ${ws.name}${suffix}`);
    }
    for (const fact of sections.memoryFacts) {
      lines.push(`- (${fact.type}/${fact.status}) ${fact.fact}`);
    }
  }

  if (sections.connectorHealth.length > 0) {
    lines.push('', '## Connectors');
    for (const conn of sections.connectorHealth) {
      const detail = conn.authHint ?? conn.lastError;
      const suffix = detail ? ` — ${detail}` : '';
      lines.push(`- [${conn.status}] ${conn.name}${suffix}`);
    }
  }

  if (lines.length === 1) {
    lines.push('', 'No new changes since the last briefing.');
  }

  return sanitizeOutreachText(lines.join('\n'));
}

export type Section = Exclude<keyof BriefingSections, 'noiseCounters'>;

export type Change = {
  key: string;
  version: string;
  route?: Route;
  section: Section;
  entry: BriefingSections[Section][number];
};

export type RecipientPlan = {
  recipientKey: Recipient;
  routes: Route[];
  sections: BriefingSections;
  renderedText: string;
};

export type BriefingCall = { key: string; requestId: string; recipient: Recipient };

export type PendingBriefingPayload = {
  call?: BriefingCall;
  briefingId: string;
  kind: BriefingKind;
  slotKey: string | null;
  windowStartAt: number;
  windowEndAt: number;
  fingerprint: string;
  recipientPlans: RecipientPlan[];
  versions: [string, string][];
  terminalTasks: string[];
  digestIds: string[];
};

export function emptyPlan(recipientKey: Recipient, noiseCounters: BriefingNoiseCounters): RecipientPlan {
  return {
    recipientKey,
    routes: [],
    renderedText: '',
    sections: {
      digestItems: [],
      taskChanges: [],
      routineRuns: [],
      routineDeactivations: [],
      workstreams: [],
      memoryFacts: [],
      connectorHealth: [],
      noiseCounters,
    },
  };
}

export function projection(plan?: RecipientPlan) {
  const sections = plan?.sections;
  return {
    digestItemCount: sections?.digestItems.length ?? 0,
    taskChangeCount: sections?.taskChanges.length ?? 0,
    routineChangeCount: sections ? sections.routineRuns.length + sections.routineDeactivations.length : 0,
    memoryChangeCount: sections ? sections.workstreams.length + sections.memoryFacts.length : 0,
    connectorIssueCount: sections?.connectorHealth.length ?? 0,
    sections: sections ?? null,
    renderedText: plan?.renderedText ?? null,
  };
}

// Wire fields can be smaller than the source. Checkpoint a continuation only after
// every selected recipient receives it. A changed source version restarts at part zero.
export function nextPart(change: Change, previous: string | undefined) {
  const prefix = `partial:${change.version}:`;
  const index = previous?.startsWith(prefix) ? Number(previous.slice(prefix.length)) : 0;
  const entry = { ...change.entry };
  let complete = true;
  function part(text: string | null, limit: number): string | null {
    if (!text) return text;
    let start = 0;
    for (let i = 0; start < text.length; i++) {
      let end = Math.min(start + limit, text.length);
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
      if (i === index) {
        if (end < text.length) complete = false;
        return text.slice(start, end);
      }
      start = end;
    }
    return null;
  }
  if ('fact' in entry) entry.fact = part(entry.fact, 1000)!;
  if ('goal' in entry) {
    entry.goal = part(entry.goal, 500);
    entry.summary = part(entry.summary, 500);
  }
  if ('error' in entry) {
    entry.error = part(entry.error, 1000);
    entry.summary = part(entry.summary, 1000);
  }
  if ('authHint' in entry) {
    entry.lastError = part(entry.lastError, 500);
    entry.authHint = part(entry.authHint, 300);
  }
  if ('sourceKind' in entry) entry.summary = part(entry.summary, 2000)!;
  return { entry, complete, version: complete ? change.version : prefix + (index + 1) };
}
