import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { Context } from '@earendil-works/chord';
import { defineDoc } from '@earendil-works/pi-durable';
import type { Harness, Tx } from '@earendil-works/pi-durable';
import { AutoMemoryIdentitySchema, MemoryStoreError } from './domain.js';
import type { MemoryRecord } from './domain.js';

export const MAX_SUPPRESSIONS = 1024;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
export const normalizeMemoryText = (value: string) => value.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ');
export function memoryIdentityKey(record: Pick<MemoryRecord, 'scope' | 'category' | 'identity'>): string | undefined {
  if (!record.identity) return undefined;
  const identity = AutoMemoryIdentitySchema.parse(record.identity);
  return digest(JSON.stringify([scopeKey(record.scope), record.category, identity.subjectKey, identity.attributeKey]));
}
export function memoryFingerprint(record: Pick<MemoryRecord, 'scope' | 'text'>): string {
  return digest(JSON.stringify([scopeKey(record.scope), normalizeMemoryText(record.text)]));
}
const scopeKey = (scope: MemoryRecord['scope']) => scope.kind === 'global' ? ['global'] : ['project', scope.projectKey];
const KeySchema = z.string().regex(/^[a-f0-9]{64}$/u);
const PolicySchema = z.strictObject({
  automaticEnabled: z.boolean(), suppressionOverflow: z.boolean(),
  suppressions: z.array(z.strictObject({ kind: z.enum(['identity', 'fingerprint']), key: KeySchema })).max(MAX_SUPPRESSIONS),
}).refine(value => new Set(value.suppressions.map(item => `${item.kind}:${item.key}`)).size === value.suppressions.length)
  .refine(value => !value.suppressionOverflow || !value.automaticEnabled);
export type MemoryPolicy = z.infer<typeof PolicySchema>;
export const MemoryPolicyDoc = defineDoc<MemoryPolicy>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
  kind: 'wivyn.memory.policy', version: 1, scope: 'session',
  initial: () => ({ automaticEnabled: true, suppressionOverflow: false, suppressions: [] }),
});
export function validateMemoryPolicy(value: unknown): MemoryPolicy {
  const parsed = PolicySchema.safeParse(value);
  if (!parsed.success || !isDeepStrictEqual(parsed.data, value)) throw new MemoryStoreError('corrupt_store');
  return value as MemoryPolicy;
}
export async function memoryPolicyInTx(tx: Tx): Promise<MemoryPolicy> {
  return validateMemoryPolicy(await tx.doc(MemoryPolicyDoc));
}
export function isMemorySuppressed(policy: MemoryPolicy, record: Pick<MemoryRecord, 'scope' | 'category' | 'identity' | 'text'>): boolean {
  const identity = memoryIdentityKey(record);
  const fingerprint = memoryFingerprint(record);
  return policy.suppressions.some(item => item.key === (item.kind === 'identity' ? identity : fingerprint));
}
/** Called in the very same transaction as active deletion. Overflow latches auto off. */
export function suppressMemory(policy: MemoryPolicy, record: Pick<MemoryRecord, 'scope' | 'category' | 'text' | 'identity'>): void {
  const identity = memoryIdentityKey(record);
  const suppression = identity ? { kind: 'identity' as const, key: identity } : { kind: 'fingerprint' as const, key: memoryFingerprint(record) };
  if (policy.suppressions.some(item => item.kind === suppression.kind && item.key === suppression.key)) return;
  if (policy.suppressions.length === MAX_SUPPRESSIONS) {
    policy.automaticEnabled = false;
    policy.suppressionOverflow = true;
  } else policy.suppressions.push(suppression);
}
/** Engine-private only: integration must expose enablement through validated private IPC. */
export function createMemoryPolicy(harness: Harness, context: Context = BACKGROUND_CONTEXT) {
  return {
    async get() {
      return structuredClone(validateMemoryPolicy(await harness.snapshot(MemoryPolicyDoc, context) ?? MemoryPolicyDoc.definition.initial()));
    },
    async setAutomaticEnabled(enabled: boolean) {
      z.boolean().parse(enabled);
      return harness.commit(async tx => {
        const policy = await memoryPolicyInTx(tx);
        if (enabled && (policy.suppressionOverflow || policy.suppressions.length === MAX_SUPPRESSIONS)) throw new MemoryStoreError('capacity');
        policy.automaticEnabled = enabled;
        return PolicySchema.parse(policy);
      }, context);
    },
  };
}
