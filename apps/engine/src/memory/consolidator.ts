import { createHash } from 'node:crypto';

// Local mirrors of frozen Issue #32; #36 replaces these with A's canonical types.
export type MemoryCategory = 'preference' | 'project_fact' | 'decision' | 'experience';
export type MemoryScope = { kind: 'global' } | { kind: 'project'; projectKey: string };
export type AutoMemoryIdentity = { subjectKey: string; attributeKey: string };
export interface AutoMemoryCandidate {
  category: MemoryCategory;
  scope: MemoryScope;
  identity: AutoMemoryIdentity;
  text: string;
  evidenceQuote: string;
}
export interface ConsolidatorRecord {
  id: string;
  category: MemoryCategory;
  scope: MemoryScope;
  identity?: AutoMemoryIdentity;
  text: string;
  authority: 'user' | 'automatic';
  revision: number;
}
export type AutoMemoryDecision =
  | { action: 'add'; candidate: AutoMemoryCandidate }
  | { action: 'update'; candidate: AutoMemoryCandidate; targetId: string; expectedRevision: number }
  | { action: 'noop' | 'skip'; candidate: AutoMemoryCandidate; reason: string };
export interface ConsolidatorInput {
  candidates: readonly AutoMemoryCandidate[];
  existingRecords: readonly ConsolidatorRecord[];
  suppressedIdentities: readonly string[];
  suppressedFingerprints: readonly string[];
}
const normalize = (text: string) => text.normalize('NFKC').toLowerCase().trim();
const content = (text: string) => normalize(text).replace(/\s+/gu, ' ');
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const bounded = (text: string, max: number) => Array.from(text).length >= 1 && Array.from(text).length <= max;
const scopeKey = (scope: MemoryScope) => scope.kind === 'global' ? ['global'] : ['project', scope.projectKey.trim()];
const contextKey = (value: { scope: MemoryScope; category: MemoryCategory }) => JSON.stringify([scopeKey(value.scope), value.category]);

/** A-compatible identity digest; exact project label case is preserved. */
export function consolidatorIdentityKey(value: { scope: MemoryScope; category: MemoryCategory; identity: AutoMemoryIdentity }): string {
  const subject = normalize(value.identity.subjectKey);
  const attribute = normalize(value.identity.attributeKey);
  if (!bounded(subject, 80) || !bounded(attribute, 80)) throw new RangeError('invalid_identity');
  return createHash('sha256').update(JSON.stringify([scopeKey(value.scope), value.category, subject, attribute])).digest('hex');
}

/** A-compatible scoped content digest, independent of category to prevent reclassification bypass. */
export function consolidatorFingerprint(value: { scope: MemoryScope; text: string }): string {
  return createHash('sha256').update(JSON.stringify([scopeKey(value.scope), content(value.text)])).digest('hex');
}

function nearby(a: string, b: string): boolean {
  const left = content(a);
  const right = content(b);
  if (left.includes(right) || right.includes(left)) return true;
  const tokens = (text: string) => new Set([...text.matchAll(/[\p{L}\p{N}_]+/gu)].flatMap(([word]) => {
    const chars = Array.from(word);
    return /\p{Script=Han}/u.test(word) ? chars.slice(1).map((char, i) => chars[i]! + char) : [word];
  }));
  const aTokens = tokens(left);
  const bTokens = tokens(right);
  const shared = [...aTokens].filter(token => bTokens.has(token)).length;
  return shared >= 2 && shared / Math.min(aTokens.size, bTokens.size) >= 0.5;
}

function explicitCorrection(candidate: AutoMemoryCandidate): boolean {
  const quote = content(candidate.evidenceQuote).replace(/[.!。！]$/u, '');
  const text = content(candidate.text).replace(/[.!。！]$/u, '');
  // shortcut: only whole affirmative correction sentences, expand via reviewed bilingual fixtures.
  // Requiring the entire proposed statement in evidence avoids a correction marker blessing unrelated text.
  if (quote !== text || /[?？;；\n]/u.test(candidate.evidenceQuote)) return false;
  if (/\b(if|might|may|maybe|could|would|should|not|never|perhaps|unless|consider|considering|instead of)\b|如果|假如|可能|也许|或许|考虑|是否|不|没|未/u.test(quote)) return false;
  return /^(?:we have now switched to|i have now switched to|we have officially decided to switch to) [a-z0-9][a-z0-9._+/#-]{0,79}$/u.test(quote)
    || /^(?:我们|我)(?:正式决定改为|已经改为|现已改用)\s*[a-z0-9][a-z0-9._+/#-]{0,79}$/u.test(quote);
}

/**
 * Pure advisory planner over Engine-validated candidates and a validated policy snapshot.
 * EVERY ADD/UPDATE requires A/D's native atomic gate to recheck live enablement/policy,
 * suppression, identity uniqueness, authority, target revision, capacity and everWritten,
 * using the same first-memory/HTTP coordination as manual creates. This is no authorizer.
 * Engine, not this function, proves evidence is a substring of the real completed user input.
 */
export function planAutomaticMemories(input: ConsolidatorInput): AutoMemoryDecision[] {
  if (input.candidates.length > 3 || input.existingRecords.length > 256) throw new RangeError('planner_input_limit');
  const entries = input.candidates.map(candidate => ({ candidate, key: consolidatorIdentityKey(candidate) }))
    .sort((a, b) => compare(a.key, b.key) || compare(content(a.candidate.text), content(b.candidate.text))
      || compare(JSON.stringify(a.candidate), JSON.stringify(b.candidate)));
  const blocked = new Set(input.suppressedIdentities);
  const fingerprints = new Set(input.suppressedFingerprints);
  const decisions: AutoMemoryDecision[] = [];
  for (const entry of entries) {
    const { candidate, key } = entry;
    const stop = (action: 'noop' | 'skip', reason: string) => decisions.push({ action, candidate, reason });
    if (!bounded(candidate.text.trim(), 1_200) || !bounded(candidate.evidenceQuote.trim(), 4_000)) {
      stop('skip', 'invalid_content'); continue;
    }
    if (blocked.has(key) || fingerprints.has(consolidatorFingerprint(candidate))) {
      stop('skip', 'suppressed'); continue;
    }
    const batch = entries.filter(entry => entry.key === key);
    if (batch.some(entry => content(entry.candidate.text) !== content(candidate.text))) {
      stop('skip', 'batch_conflict'); continue;
    }
    if (batch[0] !== entry) {
      stop('noop', 'batch_duplicate'); continue;
    }
    const records = input.existingRecords.filter(record => contextKey(record) === contextKey(candidate));
    const matches = records.filter(record => record.identity && consolidatorIdentityKey({ ...record, identity: record.identity }) === key);
    if (matches.length > 1) { stop('skip', 'existing_identity_conflict'); continue; }
    // Check legacy and differently keyed manual content before proposing any automatic write.
    if (records.some(record => record.authority === 'user' && content(record.text) === content(candidate.text))) {
      stop('noop', 'user_equivalent'); continue;
    }
    if (records.some(record => record.authority === 'user' && nearby(record.text, candidate.text))) {
      stop('skip', 'user_nearby'); continue;
    }
    const target = matches[0];
    if (target) {
      if (content(target.text) === content(candidate.text)) { stop('noop', 'equivalent'); continue; }
      if (target.authority !== 'automatic') { stop('skip', 'user_owned'); continue; }
      if (!explicitCorrection(candidate)) { stop('skip', 'unproven_correction'); continue; }
      if (!Number.isSafeInteger(target.revision) || target.revision < 1 || target.revision === Number.MAX_SAFE_INTEGER) {
        stop('skip', 'invalid_revision'); continue;
      }
      decisions.push({ action: 'update', candidate, targetId: target.id, expectedRevision: target.revision });
      continue;
    }
    if (records.some(record => content(record.text) === content(candidate.text))) { stop('noop', 'equivalent'); continue; }
    if (records.some(record => nearby(record.text, candidate.text))) { stop('skip', 'uncertain_identity'); continue; }
    if (input.existingRecords.length + decisions.filter(decision => decision.action === 'add').length >= 256) {
      stop('skip', 'capacity'); continue;
    }
    // Different candidate identities must not manufacture two near-equivalent new memories.
    if (entries.some(entry => entry.key !== key && contextKey(entry.candidate) === contextKey(candidate)
      && nearby(entry.candidate.text, candidate.text))) { stop('skip', 'uncertain_batch_identity'); continue; }
    decisions.push({ action: 'add', candidate });
  }
  return decisions;
}
