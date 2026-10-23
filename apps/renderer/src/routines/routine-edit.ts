import type { ExecutionBudget, ProactiveClient, ProactiveRequest, Routine, RoutineProposalView } from '@wivyn/contracts';
import { RoutineProposalSchema, RoutineProposalViewSchema, ZoneSchema } from '@wivyn/contracts';
import { budgetLimits } from '../lib/allowance-limits';

type ProposeInput = Extract<ProactiveRequest, { operation: 'routine_propose' }>['input'];

export type CapabilitySelection = Routine['capabilities'][number];

/** The schedule as the owner is typing it; `once` keeps its wall-clock date until submit. */
export type EditSchedule = {
  kind: 'once' | 'daily' | 'weekly';
  zone: string;
  time: string;
  /** yyyy-MM-dd, only for `once`; interpreted in the schedule's own zone. */
  date: string;
  weekdays: number[];
};

/** One window-scoped editing attempt: everything the owner changed plus the revision it targets. */
export type RoutineEditDraft = {
  attempt: string;
  routineId: string;
  conversationId: string;
  expectedRevision: number;
  title: string;
  content: string;
  schedule: EditSchedule;
  capabilities: CapabilitySelection[];
  modelRequests: number;
  toolCalls: number;
  minutes: number;
};

/** The frozen, validated shape handed to the submit controller. */
export type EditSubmitDraft = {
  attempt: string;
  routineId: string;
  expectedRevision: number;
  definition: Pick<Routine, 'conversationId' | 'title' | 'content' | 'schedule' | 'capabilities' | 'budget'>;
};

export const sameCapability = (a: CapabilitySelection, b: CapabilitySelection) => a.id === b.id && a.label === b.label;

/** Saved selections the Engine no longer offers. A renamed capability (same id, new label) counts. */
export const staleCapabilities = (available: CapabilitySelection[], selected: CapabilitySelection[]) =>
  selected.filter(c => !available.some(a => sameCapability(a, c)));

/** Available choices whose old saved name still sits in the draft: they may not be checked until it is removed. */
export const renamedChoices = (available: CapabilitySelection[], selected: CapabilitySelection[]) =>
  available.filter(a => selected.some(c => c.id === a.id && !sameCapability(c, a)));

// ---------------------------------------------------------------------------
// Schedule: wall-clock text in an IANA zone ↔ the UTC instants the contract uses.
// ---------------------------------------------------------------------------

const utcParts = (zone: string, at: number) => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(at));
  const get = (type: string) => Number(parts.find(p => p.type === type)?.value);
  return { y: get('year'), m: get('month'), d: get('day'), h: get('hour'), min: get('minute'), s: get('second') };
};

const zoneOffsetMs = (zone: string, at: number) => {
  const p = utcParts(zone, at);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s) - Math.floor(at / 1000) * 1000;
};

const pad = (n: number) => String(n).padStart(2, '0');

/** The wall-clock date and time an instant reads as in a zone: yyyy-MM-dd and HH:mm. */
export function wallInZone(at: number, zone: string): { date: string; time: string } | null {
  try {
    const p = utcParts(zone, at);
    return { date: `${p.y}-${pad(p.m)}-${pad(p.d)}`, time: `${pad(p.h)}:${pad(p.min)}` };
  } catch { return null; }
}

const readsBack = (at: number, date: string, time: string, zone: string) => {
  const wall = wallInZone(at, zone);
  return wall?.date === date && wall?.time === time;
};

/**
 * A wall-clock moment in a zone as the UTC instant the Engine stores. DST gaps do not exist and are
 * rejected; DST folds occur twice and take the earlier instant, as the Engine's calendar does.
 */
export function onceAt(date: string, time: string, zone: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  const naive = Date.parse(`${date}T${time}:00Z`);
  if (Number.isNaN(naive)) return null;
  try {
    let at = naive - zoneOffsetMs(zone, naive);
    at = naive - zoneOffsetMs(zone, at);
    // The instant must read back as the requested wall time, or the moment never existed.
    if (!readsBack(at, date, time, zone)) return null;
    // A fold runs twice: probe across the transition (no zone shifts by more than an hour) and keep
    // the earlier instant when it reads back as the same wall time too.
    const beforeOffset = zoneOffsetMs(zone, at - 90 * 60_000);
    const before = naive - beforeOffset;
    if (before < at && zoneOffsetMs(zone, before) === beforeOffset && readsBack(before, date, time, zone)) {
      return new Date(before).toISOString();
    }
    return new Date(at).toISOString();
  } catch { return null; }
}

export type ScheduleResult = { ok: true; schedule: Routine['schedule'] } | { ok: false; reason: 'zone' | 'time' | 'date' | 'weekdays' | 'gap' };

/** Builds the contract schedule from the draft's text fields, or says which field is wrong. */
export function scheduleOf(s: EditSchedule): ScheduleResult {
  if (!ZoneSchema.safeParse(s.zone).success) return { ok: false, reason: 'zone' };
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s.time)) return { ok: false, reason: 'time' };
  if (s.kind === 'daily') return { ok: true, schedule: { kind: 'daily', zone: s.zone, time: s.time } };
  if (s.kind === 'weekly') {
    const weekdays = [...new Set(s.weekdays)].filter(d => d >= 1 && d <= 7).sort((a, b) => a - b);
    if (!weekdays.length) return { ok: false, reason: 'weekdays' };
    return { ok: true, schedule: { kind: 'weekly', zone: s.zone, time: s.time, weekdays } };
  }
  const at = onceAt(s.date, s.time, s.zone);
  if (!at) return { ok: false, reason: onceAt(s.date, s.time, 'UTC') ? 'gap' : 'date' };
  return { ok: true, schedule: { kind: 'once', zone: s.zone, at } };
}

const localDate = (at: number) => {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

/** Opens an editor draft from the saved Routine, keeping its schedule shape and selections verbatim. */
export function draftOf(routine: Routine, attempt: string): RoutineEditDraft {
  const s = routine.schedule;
  const wall = s.kind === 'once' ? wallInZone(Date.parse(s.at), s.zone) : null;
  return {
    attempt, routineId: routine.routineId, conversationId: routine.conversationId, expectedRevision: routine.revision,
    title: routine.title, content: routine.content,
    schedule: {
      kind: s.kind, zone: s.zone,
      time: s.kind === 'once' ? wall?.time ?? '08:00' : s.time,
      date: s.kind === 'once' ? wall?.date ?? localDate(Date.now() + 86_400_000) : localDate(Date.now() + 86_400_000),
      weekdays: s.kind === 'weekly' ? [...s.weekdays] : [1, 2, 3, 4, 5],
    },
    capabilities: structuredClone(routine.capabilities),
    modelRequests: routine.budget.modelRequests, toolCalls: routine.budget.toolCalls, minutes: Math.round(routine.budget.durationMs / 60_000),
  };
}

/** What still stops the owner from generating a preview, in their own words. */
export function editProblem(draft: RoutineEditDraft, capabilities: { ready: boolean; available: CapabilitySelection[] }): string | null {
  if (!draft.title.trim()) return '给这个 Routine 起个名字。';
  if (!draft.content.trim()) return '写下要 Wivyn 定期做的事。';
  if (draft.content.length > 8_000) return '指令最多 8000 个字。';
  const schedule = scheduleOf(draft.schedule);
  if (!schedule.ok) {
    if (schedule.reason === 'zone') return '时区要写 IANA 名称，比如 Asia/Shanghai。';
    if (schedule.reason === 'time') return '选择一天中的运行时间。';
    if (schedule.reason === 'date') return '选择一次运行的日期。';
    if (schedule.reason === 'weekdays') return '选择每周运行的日期。';
    return '这个时刻在此时区里不存在（夏令时切换），换一个时间。';
  }
  for (const [key, { min, max }] of Object.entries(budgetLimits)) {
    const value = draft[key as keyof typeof budgetLimits];
    if (!Number.isInteger(value) || value < min || value > max) return '额度超出了范围，请检查。';
  }
  if (!capabilities.ready) return '还没有读到当前可用的能力，稍等或重试后再生成预览。';
  if (staleCapabilities(capabilities.available, draft.capabilities).length) return '先移除「已保存但当前不可用」的能力，再生成预览。';
  return null;
}

// ---------------------------------------------------------------------------
// The frozen propose: one editing attempt submits once; retries repeat it byte for byte.
// ---------------------------------------------------------------------------

export type EditSubmitOutcome =
  | { kind: 'confirmed'; view: RoutineProposalView }
  | { kind: 'conflict' }
  | { kind: 'refused' }
  | { kind: 'lost' };

type EditSubmitClient = Pick<ProactiveClient, 'propose' | 'proposal'>;

const deepFreeze = <T,>(value: T): T => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
};

const withoutMetadata = (proposal: Pick<RoutineProposalView['proposal'], 'conversationId' | 'title' | 'content' | 'schedule' | 'capabilities' | 'budget'>): string =>
  JSON.stringify([proposal.conversationId, proposal.title, proposal.content, proposal.schedule, proposal.capabilities, proposal.budget]);

/**
 * The propose half of editing. The proposal id and the whole definition freeze on the first press of
 * an attempt, so a retry after a lost reply is the identical request and can never mint a second
 * proposal. Only a definite Engine answer (accepted, conflict, refused) ends the attempt; anything
 * uncertain keeps the frozen input for the next press.
 */
export function createEditSubmit(client: () => EditSubmitClient, newId: () => string = () => crypto.randomUUID()) {
  let frozen: { attempt: string; input: ProposeInput } | null = null;
  return {
    discard: () => { frozen = null; },
    async submit(draft: EditSubmitDraft): Promise<EditSubmitOutcome> {
      const reuse = frozen?.attempt === draft.attempt;
      const input = reuse ? frozen!.input : deepFreeze({
        proposalId: newId(), routineId: draft.routineId, expectedRevision: draft.expectedRevision,
        ...structuredClone(draft.definition),
      });
      frozen = { attempt: draft.attempt, input };
      try {
        const proposal = RoutineProposalSchema.parse(await client().propose(input));
        if (proposal.proposalId !== input.proposalId || proposal.routineId !== draft.routineId
          || proposal.expectedRevision !== input.expectedRevision || withoutMetadata(proposal) !== withoutMetadata({ ...input })) return { kind: 'lost' };
        const view = RoutineProposalViewSchema.parse(await client().proposal({ proposalId: input.proposalId }));
        if (view.state !== 'pending' || view.proposal.digest !== proposal.digest) return { kind: 'lost' };
        frozen = null;
        return { kind: 'confirmed', view };
      } catch (error) {
        if (error instanceof Error && error.message === 'conflict') { frozen = null; return { kind: 'conflict' }; }
        if (error instanceof Error && error.message === 'capacity') { frozen = null; return { kind: 'refused' }; }
        return { kind: 'lost' };
      }
    },
  };
}

/** Why the Engine did not accept a proposal, in the owner's words. */
export const proposeRefusal = (code: string): string =>
  code === 'capacity' ? '待确认的提案太多了，这次没有生成。先处理上面的待确认，或等它们过期。' : '这次没有生成预览。可以修改后再试。';
