import { SkillInstructionsSchema, SkillMetadataSchema } from '@wivyn/contracts';
import type { SkillDiscovery, SkillInstructions, SkillMetadata } from '@wivyn/contracts';

export type SkillInspection = { skill: SkillMetadata } & (
  { status: 'loading' } | { status: 'available'; value: SkillInstructions } | { status: 'unavailable' }
);
/** One explicit read per open/retry. This controller has no mutation or submission port. */
export class SkillInspectionController {
  private value: SkillInspection | null = null;
  private generation = 0;
  private disposed = false;
  private listeners = new Set<() => void>();
  constructor(private readonly read: (id: string) => Promise<unknown>) {}
  getSnapshot = () => this.value;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private publish(value: SkillInspection | null) { this.value = value; for (const listener of this.listeners) listener(); }
  close = () => { this.generation++; this.publish(null); };
  dispose = () => { this.close(); this.disposed = true; this.listeners.clear(); };
  invalidate(id: string) { if (this.value?.skill.id === id) this.close(); }
  observe(discovery: SkillDiscovery) {
    if (this.value && !discovery.skills.some(skill => skill.id === this.value!.skill.id && skill.enabled)) this.close();
  }
  open(input: SkillMetadata) {
    const skill = SkillMetadataSchema.safeParse(input);
    if (this.disposed || !skill.success || !skill.data.enabled) return;
    return this.load(skill.data);
  }
  retry = () => {
    if (!this.value || this.value.status === 'loading' || this.disposed) return;
    return this.load(this.value.skill);
  };
  private async load(skill: SkillMetadata) {
    const generation = ++this.generation;
    this.publish({ skill, status: 'loading' });
    let result: SkillInspection = { skill, status: 'unavailable' };
    try {
      const parsed = SkillInstructionsSchema.safeParse(await this.read(skill.id));
      if (parsed.success && parsed.data.skill.enabled && parsed.data.skill.id === skill.id &&
          parsed.data.skill.name === skill.name && parsed.data.skill.path === skill.path)
        result = { skill, status: 'available', value: parsed.data };
    } catch { /* Fixed unavailable copy only; private runtime errors never enter presentation. */ }
    if (!this.disposed && generation === this.generation) this.publish(result);
  }
}
