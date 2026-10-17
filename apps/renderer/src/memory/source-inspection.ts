import { DesktopConversationSchema, MemoryRecordSchema } from '@wivyn/contracts';
import type { MemoryRecord, MemorySource } from '@wivyn/contracts';

/** Explicit private snapshot read only. No selection, journal payload or mutation port. */
export type SourceRead = (conversationId: string) => Promise<unknown>;
type AutoSource = Extract<MemorySource, { kind: 'auto' }>;
export type InspectedSource = {
  roles: string[];
  attribution: AutoSource;
  result: { status: 'loading' } | { status: 'available'; message: string } | { status: 'unavailable'; message: string };
};
export type Inspection = {
  key: string; id: string; revision: number; authority: MemoryRecord['authority']; sources: InspectedSource[];
};
const attributionKey = (source: AutoSource) => JSON.stringify([source.conversationId, source.requestId, source.evidenceHash]);
export function inspectionKey(record: MemoryRecord): string {
  return JSON.stringify([record.id, record.revision, record.authority, record.source, record.latestAutoEvidence ?? null]);
}
export function captureInspection(input: MemoryRecord): Inspection | null {
  const parsed = MemoryRecordSchema.safeParse(input);
  if (!parsed.success) return null;
  const record = parsed.data;
  if (record.source.kind !== 'auto') return null;
  const original = record.source;
  const sources: InspectedSource[] = [{ roles: ['Original automatic source'], attribution: original, result: { status: 'loading' } }];
  if (record.latestAutoEvidence) {
    if (attributionKey(original) === attributionKey(record.latestAutoEvidence)) sources[0]!.roles.push('Latest automatic correction');
    else sources.push({ roles: ['Latest automatic correction'], attribution: record.latestAutoEvidence, result: { status: 'loading' } });
  }
  return { key: inspectionKey(record), id: record.id, revision: record.revision, authority: record.authority, sources };
}

export function resolveSource(reply: unknown, source: AutoSource): InspectedSource['result'] {
  const parsed = DesktopConversationSchema.safeParse(reply);
  if (!parsed.success || parsed.data.snapshot.conversationId !== source.conversationId) {
    return { status: 'unavailable', message: 'Saved conversation reply could not be validated.' };
  }
  const matches = parsed.data.snapshot.requests.filter(request => request.requestId === source.requestId);
  const request = matches[0];
  if (matches.length !== 1 || !request) return { status: 'unavailable', message: 'The exact saved source request is unavailable.' };
  if (request.outcome.status !== 'answered') return { status: 'unavailable', message: 'The source request has no answered committed outcome.' };
  return { status: 'available', message: request.message };
}

/** Ephemeral one-inspector state; every close/replacement/attempt advances the reply fence. */
export class SourceInspection {
  private value: Inspection | null = null;
  private generation = 0;
  private listeners = new Set<() => void>();
  constructor(private readonly read: SourceRead, private readonly records: () => readonly MemoryRecord[]) {}
  getSnapshot = () => this.value;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private publish(value: Inspection | null) { this.value = value; for (const listener of this.listeners) listener(); }
  close = () => { this.generation++; this.publish(null); };
  retain = () => {
    if (this.value && !this.records().some(record => inspectionKey(record) === this.value!.key)) this.close();
  };
  open(record: MemoryRecord) {
    this.generation++;
    const captured = captureInspection(record);
    this.publish(captured);
    if (captured) void this.load(false);
  }
  retry = () => this.load(true);
  private async load(failedOnly: boolean) {
    this.retain();
    const captured = this.value;
    if (!captured || (failedOnly && captured.sources.some(source => source.result.status === 'loading'))) return;
    const targets = captured.sources.filter(source => !failedOnly || source.result.status === 'unavailable');
    if (!targets.length) return;
    const generation = ++this.generation;
    this.publish({ ...captured, sources: captured.sources.map<InspectedSource>(source => targets.includes(source) ? { ...source, result: { status: 'loading' } } : source) });
    // Each attempt reads at most two explicit conversations, shared by all matching roles.
    await Promise.all([...new Set(targets.map(source => source.attribution.conversationId))].map(async conversationId => {
      let reply: unknown;
      let rejected = false;
      try { reply = await this.read(conversationId); } catch { rejected = true; }
      this.retain();
      if (generation !== this.generation || this.value?.key !== captured.key) return;
      this.publish({ ...this.value, sources: this.value.sources.map<InspectedSource>(source =>
        targets.some(target => attributionKey(target.attribution) === attributionKey(source.attribution)) && source.attribution.conversationId === conversationId
          ? { ...source, result: rejected ? { status: 'unavailable', message: 'Saved conversation could not be read. Retry explicitly when the Engine is available.' } : resolveSource(reply, source.attribution) }
          : source) });
    }));
  }
}
