import type { MindValue, Op } from '../../runtime/mind.js';
import { scanTypedForgetReason } from './secrets.js';
import { memoryOp, type MemoryStore } from './store.js';
import { extractCriticalValues, MAX_RECORD_NAME_CHARS, normalizeFact, normalizeName, slugifyRecordName } from './typed-normalize.js';
import {
  attachGroup,
  checkTypedMutationProvenance,
  isTypedMemoryType,
  isWorldEntityKind,
  mergeAliases,
  parseAliases,
  type TypedBatchState,
  type TypedFactRow,
  type TypedForgetContext,
  type TypedForgetInput,
  type TypedForgetMeta,
  type TypedForgetPlan,
  type TypedLegacyRefRow,
  type TypedMemoryType,
  type TypedRecordEvidenceRow,
  type TypedRecordRow,
  type TypedWriteMeta,
  type WorldEntityKind,
} from './typed.js';

/**
 * Returns true if `fact` is protected from cross-origin mutation/invalidation by non-owner turns:
 * either originally authored as `owner`/`migration`, OR supported by independently verified owner/migration
 * evidence (preserving the distinction between original authorship and later owner confirmation, #27).
 */
export function hasOwnerFactProtection(
  store: MemoryStore,
  fact: TypedFactRow,
  batchState?: TypedBatchState,
): boolean {
  if (fact.provenance_origin === 'owner' || fact.provenance_origin === 'migration') {
    return true;
  }
  const pendingEv = batchState?.evidenceRows?.get(fact.id);
  if (
    pendingEv?.some(
      ev =>
        (ev.provenance_origin === 'owner' && ev.role === 'owner') ||
        (ev.provenance_origin === 'migration' && (ev.role === 'owner' || ev.role === 'system')),
    )
  ) {
    return true;
  }
  try {
    const row = store.db
      .prepare(
        `SELECT 1 FROM memory_fact_evidence
         WHERE fact_id=?
           AND ((provenance_origin='owner' AND role='owner')
             OR (provenance_origin='migration' AND role IN ('owner','system')))
         LIMIT 1`,
      )
      .get(fact.id);
    return Boolean(row);
  } catch {
    return false;
  }
}

type ResolvedRecord = {
  record: TypedRecordRow;
  before: TypedRecordRow | null;
  changed: boolean;
};

export function resolveOrCreateRecord(
  store: MemoryStore,
  type: TypedMemoryType,
  meta: TypedWriteMeta | undefined,
  now: number,
  pendingRecords?: Map<string, TypedRecordRow>,
): { ok: true; resolved: ResolvedRecord } | { ok: false; reason: string } {
  const getRecord = (path: string): TypedRecordRow | undefined => {
    const pending = pendingRecords?.get(path);
    if (pending) return pending;
    return store.db.prepare('SELECT * FROM memory_records WHERE path=?').get(path) as TypedRecordRow | undefined;
  };
  const listByType = (t: TypedMemoryType): TypedRecordRow[] => {
    const dbRows = store.db.prepare('SELECT * FROM memory_records WHERE type=?').all(t) as TypedRecordRow[];
    if (!pendingRecords?.size) return dbRows;
    const byPath = new Map(dbRows.map(r => [r.path, r]));
    for (const r of pendingRecords.values()) {
      if (r.type === t) byPath.set(r.path, r);
    }
    return [...byPath.values()];
  };

  const applyRecordUpdates = (existing: TypedRecordRow): ResolvedRecord => {
    const isSingleton = type === 'user_profile' || type === 'behavior';
    const existingAliases = parseAliases(existing.aliases);
    const mergedAliases = isSingleton ? existingAliases : mergeAliases(existingAliases, meta?.aliases);
    const aliasesJson = JSON.stringify(mergedAliases);
    const nextGoal =
      type === 'workstream' && meta?.goal !== undefined ? meta.goal.trim().slice(0, 500) || null : existing.goal;
    const nextLifecycle =
      type === 'workstream' && meta?.lifecycleStatus !== undefined
        ? meta.lifecycleStatus
        : existing.lifecycle_status === 'archived'
          ? 'active'
          : existing.lifecycle_status;
    const changed =
      aliasesJson !== existing.aliases ||
      nextGoal !== existing.goal ||
      nextLifecycle !== existing.lifecycle_status;
    const updated: TypedRecordRow = {
      ...existing,
      aliases: aliasesJson,
      goal: nextGoal,
      lifecycle_status: nextLifecycle,
      updated_at: now,
    };
    return { record: updated, before: existing, changed: changed || updated.updated_at !== existing.updated_at };
  };

  const validateSingletonMeta = (expectedName: string): string | null => {
    if (meta?.kind !== undefined || meta?.goal !== undefined || meta?.lifecycleStatus !== undefined) {
      return 'invalid_record_selector';
    }
    if (meta?.aliases && meta.aliases.length > 0) {
      return 'invalid_record_selector';
    }
    if (meta?.name !== undefined) {
      const trimmedName = meta.name.trim();
      if (!trimmedName || normalizeName(trimmedName) !== normalizeName(expectedName)) {
        return 'invalid_record_selector';
      }
    }
    return null;
  };

  if (type === 'user_profile') {
    const path = 'user_profile/owner';
    if (meta?.path && meta.path !== path) return { ok: false, reason: 'invalid_record_path' };
    const singletonErr = validateSingletonMeta('Owner');
    if (singletonErr) return { ok: false, reason: singletonErr };
    const existing = getRecord(path);
    if (existing) return { ok: true, resolved: applyRecordUpdates(existing) };
    return {
      ok: true,
      resolved: {
        record: {
          path,
          type,
          slug: 'owner',
          name: 'Owner',
          entity_kind: null,
          aliases: '[]',
          goal: null,
          lifecycle_status: 'active',
          summary: null,
          created_at: now,
          updated_at: now,
        },
        before: null,
        changed: true,
      },
    };
  }

  if (type === 'behavior') {
    const path = 'behavior/rules';
    if (meta?.path && meta.path !== path) return { ok: false, reason: 'invalid_record_path' };
    const singletonErr = validateSingletonMeta('Behavioral Rules');
    if (singletonErr) return { ok: false, reason: singletonErr };
    const existing = getRecord(path);
    if (existing) return { ok: true, resolved: applyRecordUpdates(existing) };
    return {
      ok: true,
      resolved: {
        record: {
          path,
          type,
          slug: 'rules',
          name: 'Behavioral Rules',
          entity_kind: null,
          aliases: '[]',
          goal: null,
          lifecycle_status: 'active',
          summary: null,
          created_at: now,
          updated_at: now,
        },
        before: null,
        changed: true,
      },
    };
  }

  if (type === 'world') {
    if (meta?.path) {
      const m = /^world\/(person|place|organization)\/([^/]+)$/.exec(meta.path);
      if (!m) return { ok: false, reason: 'invalid_record_path' };
      const pathKind = m[1] as WorldEntityKind;
      const pathSlug = m[2]!;
      const canonicalSlug = slugifyRecordName(pathSlug);
      if (!canonicalSlug || pathSlug !== canonicalSlug) {
        return { ok: false, reason: 'invalid_record_path' };
      }
      if (meta.kind && meta.kind !== pathKind) return { ok: false, reason: 'entity_kind_mismatch' };
      const existing = getRecord(meta.path);
      if (existing) {
        if (existing.type !== 'world' || existing.entity_kind !== pathKind) {
          return { ok: false, reason: 'entity_kind_mismatch' };
        }
        if (meta.name !== undefined) {
          const trimmedName = meta.name.trim();
          if (!trimmedName) return { ok: false, reason: 'invalid_record_name' };
          const norm = normalizeName(trimmedName);
          const sameIdentity =
            normalizeName(existing.name) === norm ||
            parseAliases(existing.aliases).some(alias => normalizeName(alias) === norm);
          if (!sameIdentity) {
            return { ok: false, reason: 'record_identity_mismatch' };
          }
        }
        return { ok: true, resolved: applyRecordUpdates(existing) };
      }
      if (meta.name !== undefined) {
        const trimmedName = meta.name.trim();
        if (!trimmedName) return { ok: false, reason: 'invalid_record_name' };
        if (slugifyRecordName(trimmedName) !== canonicalSlug) {
          return { ok: false, reason: 'record_identity_mismatch' };
        }
      }
      const displayName = (meta.name?.trim() || pathSlug).slice(0, MAX_RECORD_NAME_CHARS);
      return {
        ok: true,
        resolved: {
          record: {
            path: meta.path,
            type: 'world',
            slug: canonicalSlug,
            name: displayName,
            entity_kind: pathKind,
            aliases: JSON.stringify(mergeAliases([], meta.aliases)),
            goal: null,
            lifecycle_status: 'active',
            summary: null,
            created_at: now,
            updated_at: now,
          },
          before: null,
          changed: true,
        },
      };
    }

    if (!meta?.kind || !isWorldEntityKind(meta.kind)) return { ok: false, reason: 'world_entity_kind_required' };
    if (!meta.name?.trim()) return { ok: false, reason: 'record_name_required' };
    const normInput = normalizeName(meta.name);
    const sameKindActive = listByType('world').filter(
      r => r.entity_kind === meta.kind && r.lifecycle_status !== 'archived',
    );
    const byName = sameKindActive.find(r => normalizeName(r.name) === normInput);
    if (byName) return { ok: true, resolved: applyRecordUpdates(byName) };

    const byAlias = sameKindActive.filter(r =>
      parseAliases(r.aliases).some(alias => normalizeName(alias) === normInput),
    );
    if (byAlias.length === 1) return { ok: true, resolved: applyRecordUpdates(byAlias[0]!) };
    if (byAlias.length > 1) return { ok: false, reason: 'ambiguous_record_alias' };

    const slug = slugifyRecordName(meta.name);
    if (!slug) return { ok: false, reason: 'invalid_record_name' };
    const path = `world/${meta.kind}/${slug}`;
    const existingByPath = getRecord(path);
    if (existingByPath) {
      const sameIdentity =
        normalizeName(existingByPath.name) === normInput ||
        parseAliases(existingByPath.aliases).some(alias => normalizeName(alias) === normInput);
      if (!sameIdentity) {
        return { ok: false, reason: 'record_slug_collision' };
      }
      return { ok: true, resolved: applyRecordUpdates(existingByPath) };
    }

    return {
      ok: true,
      resolved: {
        record: {
          path,
          type: 'world',
          slug,
          name: meta.name.trim().slice(0, MAX_RECORD_NAME_CHARS),
          entity_kind: meta.kind,
          aliases: JSON.stringify(mergeAliases([], meta.aliases)),
          goal: null,
          lifecycle_status: 'active',
          summary: null,
          created_at: now,
          updated_at: now,
        },
        before: null,
        changed: true,
      },
    };
  }

  // type === 'workstream'
  if (meta?.path) {
    const m = /^workstream\/([^/]+)$/.exec(meta.path);
    if (!m) return { ok: false, reason: 'invalid_record_path' };
    const pathSlug = m[1]!;
    const canonicalSlug = slugifyRecordName(pathSlug);
    if (!canonicalSlug || pathSlug !== canonicalSlug) {
      return { ok: false, reason: 'invalid_record_path' };
    }
    const existing = getRecord(meta.path);
    if (existing) {
      if (existing.type !== 'workstream') return { ok: false, reason: 'invalid_record_path' };
      if (meta.name !== undefined) {
        const trimmedName = meta.name.trim();
        if (!trimmedName) return { ok: false, reason: 'invalid_record_name' };
        const norm = normalizeName(trimmedName);
        const sameIdentity =
          normalizeName(existing.name) === norm ||
          parseAliases(existing.aliases).some(alias => normalizeName(alias) === norm);
        if (!sameIdentity) {
          return { ok: false, reason: 'record_identity_mismatch' };
        }
      }
      return { ok: true, resolved: applyRecordUpdates(existing) };
    }
    if (meta.name !== undefined) {
      const trimmedName = meta.name.trim();
      if (!trimmedName) return { ok: false, reason: 'invalid_record_name' };
      if (slugifyRecordName(trimmedName) !== canonicalSlug) {
        return { ok: false, reason: 'record_identity_mismatch' };
      }
    }
    return {
      ok: true,
      resolved: {
        record: {
          path: meta.path,
          type: 'workstream',
          slug: canonicalSlug,
          name: (meta.name?.trim() || pathSlug).slice(0, MAX_RECORD_NAME_CHARS),
          entity_kind: null,
          aliases: JSON.stringify(mergeAliases([], meta.aliases)),
          goal: meta.goal?.trim().slice(0, 500) || null,
          lifecycle_status: meta.lifecycleStatus ?? 'active',
          summary: null,
          created_at: now,
          updated_at: now,
        },
        before: null,
        changed: true,
      },
    };
  }

  if (!meta?.name?.trim()) return { ok: false, reason: 'record_name_required' };
  const normInput = normalizeName(meta.name);
  const activeWorkstreams = listByType('workstream').filter(r => r.lifecycle_status !== 'archived');
  const byName = activeWorkstreams.find(r => normalizeName(r.name) === normInput);
  if (byName) return { ok: true, resolved: applyRecordUpdates(byName) };

  const byAlias = activeWorkstreams.filter(r =>
    parseAliases(r.aliases).some(alias => normalizeName(alias) === normInput),
  );
  if (byAlias.length === 1) return { ok: true, resolved: applyRecordUpdates(byAlias[0]!) };
  if (byAlias.length > 1) return { ok: false, reason: 'ambiguous_record_alias' };

  const slug = slugifyRecordName(meta.name);
  if (!slug) return { ok: false, reason: 'invalid_record_name' };
  const path = `workstream/${slug}`;
  const existingByPath = getRecord(path);
  if (existingByPath) {
    const sameIdentity =
      normalizeName(existingByPath.name) === normInput ||
      parseAliases(existingByPath.aliases).some(alias => normalizeName(alias) === normInput);
    if (!sameIdentity) {
      return { ok: false, reason: 'record_slug_collision' };
    }
    return { ok: true, resolved: applyRecordUpdates(existingByPath) };
  }

  return {
    ok: true,
    resolved: {
      record: {
        path,
        type: 'workstream',
        slug,
        name: meta.name.trim().slice(0, MAX_RECORD_NAME_CHARS),
        entity_kind: null,
        aliases: JSON.stringify(mergeAliases([], meta.aliases)),
        goal: meta.goal?.trim().slice(0, 500) || null,
        lifecycle_status: meta.lifecycleStatus ?? 'active',
        summary: null,
        created_at: now,
        updated_at: now,
      },
      before: null,
      changed: true,
    },
  };
}


type ForgetSelectorResult =
  | { kind: 'resolved'; path: string }
  | { kind: 'omitted'; entityKind?: WorldEntityKind | undefined }
  | { kind: 'not_found' }
  | { kind: 'invalid'; reason: string };

function resolveForgetSelector(
  store: MemoryStore,
  type: TypedMemoryType,
  meta: TypedForgetMeta | undefined,
): ForgetSelectorResult {
  const hasPath = meta?.path !== undefined;
  const hasName = meta?.name !== undefined;
  const hasKind = meta?.kind !== undefined;

  if (type === 'user_profile' || type === 'behavior') {
    const expected = type === 'user_profile' ? 'user_profile/owner' : 'behavior/rules';
    if (hasKind) return { kind: 'invalid', reason: 'invalid_record_selector' };
    if (hasPath) {
      if (meta!.path!.trim() !== expected) return { kind: 'invalid', reason: 'invalid_record_path' };
    }
    if (hasName) {
      const trimmedName = meta!.name!.trim();
      if (!trimmedName) return { kind: 'invalid', reason: 'invalid_record_name' };
      const norm = normalizeName(trimmedName);
      const allowedNames = type === 'user_profile' ? ['owner'] : ['rules', 'behavioral rules'];
      if (!allowedNames.includes(norm)) return { kind: 'not_found' };
    }
    return { kind: 'resolved', path: expected };
  }

  if (type === 'world') {
    if (hasKind && !isWorldEntityKind(meta!.kind!)) {
      return { kind: 'invalid', reason: 'invalid_entity_kind' };
    }
    if (hasPath) {
      const trimmedPath = meta!.path!.trim();
      const m = /^world\/(person|place|organization)\/([^/]+)$/.exec(trimmedPath);
      if (!m) return { kind: 'invalid', reason: 'invalid_record_path' };
      const pathKind = m[1] as WorldEntityKind;
      const pathSlug = m[2]!;
      const canonicalSlug = slugifyRecordName(pathSlug);
      if (!canonicalSlug || pathSlug !== canonicalSlug) {
        return { kind: 'invalid', reason: 'invalid_record_path' };
      }
      if (hasKind && meta!.kind !== pathKind) {
        return { kind: 'invalid', reason: 'entity_kind_mismatch' };
      }
      const record = store.db.prepare('SELECT * FROM memory_records WHERE path=?').get(trimmedPath) as
        | TypedRecordRow
        | undefined;
      if (!record || record.type !== 'world' || record.entity_kind !== pathKind) {
        return { kind: 'not_found' };
      }
      if (hasName) {
        const trimmedName = meta!.name!.trim();
        if (!trimmedName) return { kind: 'invalid', reason: 'invalid_record_name' };
        const norm = normalizeName(trimmedName);
        const matchesName =
          normalizeName(record.name) === norm ||
          parseAliases(record.aliases).some(a => normalizeName(a) === norm);
        if (!matchesName) return { kind: 'invalid', reason: 'record_identity_mismatch' };
      }
      return { kind: 'resolved', path: record.path };
    }

    if (hasName) {
      const trimmedName = meta!.name!.trim();
      if (!trimmedName) return { kind: 'invalid', reason: 'invalid_record_name' };
      const norm = normalizeName(trimmedName);
      const candidates = (
        store.db.prepare("SELECT * FROM memory_records WHERE type='world'").all() as TypedRecordRow[]
      ).filter(r => !hasKind || r.entity_kind === meta!.kind);

      const byName = candidates.filter(r => normalizeName(r.name) === norm);
      if (byName.length === 1) return { kind: 'resolved', path: byName[0]!.path };
      if (byName.length > 1) return { kind: 'invalid', reason: 'ambiguous_record_name' };

      const byAlias = candidates.filter(r => parseAliases(r.aliases).some(a => normalizeName(a) === norm));
      if (byAlias.length === 1) return { kind: 'resolved', path: byAlias[0]!.path };
      if (byAlias.length > 1) return { kind: 'invalid', reason: 'ambiguous_record_alias' };

      const slug = slugifyRecordName(trimmedName);
      if (!slug) return { kind: 'invalid', reason: 'invalid_record_name' };
      const bySlug = candidates.filter(r => r.slug === slug);
      if (bySlug.length === 1) {
        const only = bySlug[0]!;
        if (
          normalizeName(only.name) === norm ||
          parseAliases(only.aliases).some(a => normalizeName(a) === norm)
        ) {
          return { kind: 'resolved', path: only.path };
        }
        return { kind: 'not_found' };
      }
      if (bySlug.length > 1) return { kind: 'invalid', reason: 'ambiguous_record_name' };
      return { kind: 'not_found' };
    }

    // Selector omitted (only optional `kind` filter) -> permit type-wide search (narrowed by `kind` if present).
    return { kind: 'omitted', ...(hasKind ? { entityKind: meta!.kind } : {}) };
  }

  // type === 'workstream'
  if (hasKind) return { kind: 'invalid', reason: 'invalid_record_selector' };
  if (hasPath) {
    const trimmedPath = meta!.path!.trim();
    const m = /^workstream\/([^/]+)$/.exec(trimmedPath);
    if (!m) return { kind: 'invalid', reason: 'invalid_record_path' };
    const pathSlug = m[1]!;
    const canonicalSlug = slugifyRecordName(pathSlug);
    if (!canonicalSlug || pathSlug !== canonicalSlug) {
      return { kind: 'invalid', reason: 'invalid_record_path' };
    }
    const record = store.db.prepare('SELECT * FROM memory_records WHERE path=?').get(trimmedPath) as
      | TypedRecordRow
      | undefined;
    if (!record || record.type !== 'workstream') return { kind: 'not_found' };
    if (hasName) {
      const trimmedName = meta!.name!.trim();
      if (!trimmedName) return { kind: 'invalid', reason: 'invalid_record_name' };
      const norm = normalizeName(trimmedName);
      const matchesName =
        normalizeName(record.name) === norm ||
        parseAliases(record.aliases).some(a => normalizeName(a) === norm);
      if (!matchesName) return { kind: 'invalid', reason: 'record_identity_mismatch' };
    }
    return { kind: 'resolved', path: record.path };
  }

  if (hasName) {
    const trimmedName = meta!.name!.trim();
    if (!trimmedName) return { kind: 'invalid', reason: 'invalid_record_name' };
    const norm = normalizeName(trimmedName);
    const candidates = store.db
      .prepare("SELECT * FROM memory_records WHERE type='workstream'")
      .all() as TypedRecordRow[];

    const byName = candidates.filter(r => normalizeName(r.name) === norm);
    if (byName.length === 1) return { kind: 'resolved', path: byName[0]!.path };
    if (byName.length > 1) return { kind: 'invalid', reason: 'ambiguous_record_name' };

    const byAlias = candidates.filter(r => parseAliases(r.aliases).some(a => normalizeName(a) === norm));
    if (byAlias.length === 1) return { kind: 'resolved', path: byAlias[0]!.path };
    if (byAlias.length > 1) return { kind: 'invalid', reason: 'ambiguous_record_alias' };

    const slug = slugifyRecordName(trimmedName);
    if (!slug) return { kind: 'invalid', reason: 'invalid_record_name' };
    const bySlug = candidates.filter(r => r.slug === slug);
    if (bySlug.length === 1) {
      const only = bySlug[0]!;
      if (
        normalizeName(only.name) === norm ||
        parseAliases(only.aliases).some(a => normalizeName(a) === norm)
      ) {
        return { kind: 'resolved', path: only.path };
      }
      return { kind: 'not_found' };
    }
    return { kind: 'not_found' };
  }

  return { kind: 'omitted' };
}

export function planTypedForget(
  store: MemoryStore,
  input: TypedForgetInput,
  context: TypedForgetContext,
): TypedForgetPlan {
  if (!isTypedMemoryType(input.type)) {
    return { status: 'rejected', ops: [], reason: 'unsupported_memory_type' };
  }
  const type = input.type;
  const authError = checkTypedMutationProvenance(context.provenance, type);
  if (authError) {
    return { status: 'rejected', ops: [], reason: authError };
  }

  // Scan forget reason BEFORE constructing any Op (#7).
  const reasonScan = scanTypedForgetReason(input.meta?.reason);
  if (reasonScan.verdict === 'block') {
    return { status: 'rejected', ops: [], reason: 'secret_or_pii_blocked' };
  }

  const trimmed = input.fact.trim();
  if (!trimmed) return { status: 'not_found', ops: [] };

  const selector = resolveForgetSelector(store, type, input.meta);
  if (selector.kind === 'invalid') {
    return { status: 'rejected', ops: [], reason: selector.reason };
  }
  if (selector.kind === 'not_found') {
    return { status: 'not_found', ops: [] };
  }

  let pool: TypedFactRow[];
  if (selector.kind === 'resolved') {
    pool = store.db
      .prepare("SELECT * FROM memory_facts WHERE record_path=? AND type=? AND status='active'")
      .all(selector.path, type) as TypedFactRow[];
  } else if (selector.entityKind) {
    pool = store.db
      .prepare(
        `SELECT f.* FROM memory_facts f
         JOIN memory_records r ON r.path = f.record_path
         WHERE f.type=? AND f.status='active' AND r.entity_kind=?`,
      )
      .all(type, selector.entityKind) as TypedFactRow[];
  } else {
    pool = store.db
      .prepare("SELECT * FROM memory_facts WHERE type=? AND status='active'")
      .all(type) as TypedFactRow[];
  }

  let matches = pool.filter(row => row.fact === trimmed);
  if (matches.length === 0) {
    const normalized = normalizeFact(trimmed);
    const targetValues = extractCriticalValues(trimmed);
    matches = pool.filter(row => {
      if (row.normalized_fact !== normalized) return false;
      const rowValues = extractCriticalValues(row.fact);
      if (rowValues.length !== targetValues.length) return false;
      return rowValues.every((v, i) => v === targetValues[i]);
    });
  }

  if (matches.length === 0) {
    return { status: 'not_found', ops: [] };
  }
  if (matches.length > 1) {
    return {
      status: 'ambiguous',
      ops: [],
      candidates: matches.map(m => ({
        recordPath: m.record_path,
        fact: m.fact,
        factDate: m.fact_date,
      })),
    };
  }

  const target = matches[0]!;
  // Cross-origin protection matching near-duplicate refinement (#3, #27):
  // non-owner turns cannot invalidate owner/migration-written or owner-confirmed facts in any record type.
  if (
    hasOwnerFactProtection(store, target) &&
    context.provenance !== 'owner' &&
    context.provenance !== 'migration'
  ) {
    return { status: 'rejected', ops: [], reason: 'provenance_owner_required' };
  }

  const rawReason = reasonScan.verdict === 'redact' ? reasonScan.reason : reasonScan.reason;
  const reason = rawReason?.trim().slice(0, 200) || 'explicit_forget';
  const after: TypedFactRow = {
    ...target,
    status: 'forgotten',
    valid_until: context.now,
    updated_at: context.now,
    forgotten_at: context.now,
    forget_reason: reason,
  };

  const groupId = `typed_forget:${target.id}`;
  const summaryGroupId = `typed_forget_summary:${target.id}`;
  const factOps: Op[] = [
    memoryOp('memory_facts', after as unknown as MindValue, target as unknown as MindValue),
  ];

  // Put derived summary invalidation in a separate group so a later unrelated write touching
  // `memory_records` never prevents rewinding/reverting the `memory_facts` forget op (#6, #19).
  const summaryOps: Op[] = [];
  const recRow = store.db.prepare('SELECT * FROM memory_records WHERE path=?').get(target.record_path) as
    | TypedRecordRow
    | undefined;
  if (recRow && recRow.summary !== null) {
    summaryOps.push(
      memoryOp(
        'memory_records',
        { ...recRow, summary: null, updated_at: context.now } as unknown as MindValue,
        recRow as unknown as MindValue,
      ),
    );
    try {
      const sumEvRows = store.db
        .prepare("SELECT * FROM memory_record_evidence WHERE record_path=? AND field='summary'")
        .all(target.record_path) as TypedRecordEvidenceRow[];
      for (const evRow of sumEvRows) {
        summaryOps.push(memoryOp('memory_record_evidence', null, evRow as unknown as MindValue));
      }
    } catch {
      // Ignore if table absent in synthetic DBs.
    }
  }

  // Mark ALL legacy_ref mappings (both standing_order:* AND node:*) pointing to this fact OR its superseded
  // ancestor chain as suppressed so neither startup reconciliation nor prompt activation resurrects an explicitly forgotten rule (#7, #14, #15).
  try {
    const lineageFactIds = new Set<string>([target.id]);
    const lineageFacts: TypedFactRow[] = [target];
    const walkQueue: string[] = [target.id];
    while (walkQueue.length > 0) {
      const curId = walkQueue.shift()!;
      const preds = store.db
        .prepare("SELECT * FROM memory_facts WHERE superseded_by=? AND status='superseded'")
        .all(curId) as TypedFactRow[];
      for (const p of preds) {
        if (!lineageFactIds.has(p.id)) {
          lineageFactIds.add(p.id);
          lineageFacts.push(p);
          walkQueue.push(p.id);
        }
      }
    }
    const seen = new Set<string>();
    for (const lf of lineageFacts) {
      const linkedRefs = store.db
        .prepare('SELECT * FROM memory_legacy_refs WHERE fact_id=?')
        .all(lf.id) as TypedLegacyRefRow[];
      for (const refRow of linkedRefs) {
        if (seen.has(refRow.legacy_ref)) continue;
        seen.add(refRow.legacy_ref);
        if (refRow.suppressed === 1) continue;
        const suppressedRow: TypedLegacyRefRow = {
          ...refRow,
          suppressed: 1,
          updated_at: context.now,
        };
        factOps.push(
          memoryOp('memory_legacy_refs', suppressedRow as unknown as MindValue, refRow as unknown as MindValue),
        );
      }
      if (
        lf.legacy_ref &&
        (lf.legacy_ref.startsWith('standing_order:') || lf.legacy_ref.startsWith('node:')) &&
        !seen.has(lf.legacy_ref)
      ) {
        seen.add(lf.legacy_ref);
        const existingRef = store.db
          .prepare('SELECT * FROM memory_legacy_refs WHERE legacy_ref=?')
          .get(lf.legacy_ref) as TypedLegacyRefRow | undefined;
        if (existingRef && existingRef.suppressed === 1) continue;
        const suppressedRow: TypedLegacyRefRow = existingRef
          ? { ...existingRef, suppressed: 1, updated_at: context.now }
          : {
              legacy_ref: lf.legacy_ref,
              fact_id: lf.id,
              source_version: null,
              suppressed: 1,
              updated_at: context.now,
            };
        factOps.push(
          memoryOp(
            'memory_legacy_refs',
            suppressedRow as unknown as MindValue,
            (existingRef ?? null) as unknown as MindValue,
          ),
        );
      }
    }
  } catch {
    // Ignore if memory_legacy_refs table is absent in legacy synthetic test DBs.
  }

  return {
    status: 'forgotten',
    ops: [...attachGroup(factOps, groupId), ...attachGroup(summaryOps, summaryGroupId)],
    recordPath: target.record_path,
    factId: target.id,
    validFrom: target.valid_from,
    validUntil: context.now,
  };
}

/**
 * Collapse duplicate-key typed memory ops within one changeset, topologically order them by FK dependencies
 * (memory_records -> memory_facts with superseded_by targets before sources -> evidence -> record_evidence -> legacy_refs -> deletes),
 * and unify atomic groups for connected dependent units (#17, #20, #24).
 */
export function collapseAndOrderTypedOps(ops: readonly Op[], groupPrefix?: string): Op[] {
  if (!ops.length) return [];

  // 1. Collapse repeated mutations to the same (module, op, id), keeping original `before` and latest `after`.
  const byKey = new Map<string, Op>();
  const keyOrder: string[] = [];
  // Track group equivalences when two grouped ops collide on the same primary key.
  const parentGroup = new Map<string, string>();
  const findGroup = (g: string): string => {
    let cur = g;
    while (parentGroup.has(cur) && parentGroup.get(cur) !== cur) {
      cur = parentGroup.get(cur)!;
    }
    let node = g;
    while (parentGroup.has(node) && parentGroup.get(node) !== cur) {
      const next = parentGroup.get(node)!;
      parentGroup.set(node, cur);
      node = next;
    }
    return cur;
  };
  const unionGroup = (a: string | undefined, b: string | undefined) => {
    if (!a || !b) return;
    const ra = findGroup(a);
    const rb = findGroup(b);
    if (ra !== rb) parentGroup.set(rb, ra);
  };

  for (const op of ops) {
    const key = `${op.module}:${op.op}:${op.id}`;
    const prior = byKey.get(key);
    if (!prior) {
      keyOrder.push(key);
      byKey.set(key, op);
      if (op.group) parentGroup.set(op.group, op.group);
    } else {
      unionGroup(prior.group, op.group);
      const mergedGroup = prior.group ?? op.group;
      byKey.set(key, {
        ...op,
        before: prior.before,
        ...(mergedGroup ? { group: mergedGroup } : {}),
      });
    }
  }

  // Drop no-op insert-then-delete pairs.
  const collapsed = keyOrder
    .map(k => byKey.get(k)!)
    .filter(op => !(op.before === null && op.after === null));

  // Unify groups across FK edges inside the batch (fact -> superseded_by fact, fact -> record, evidence -> fact).
  const factGroup = new Map<string, string>();
  const recordGroup = new Map<string, string>();
  for (const op of collapsed) {
    if (!op.group || op.module !== 'memory') continue;
    const row = (op.after ?? op.before) as Record<string, MindValue> | null;
    if (!row) continue;
    if (op.op === 'memory_records' && typeof row.path === 'string') {
      const prev = recordGroup.get(row.path);
      if (prev) unionGroup(prev, op.group);
      recordGroup.set(row.path, op.group);
    } else if (op.op === 'memory_facts' && typeof row.id === 'string') {
      const prev = factGroup.get(row.id);
      if (prev) unionGroup(prev, op.group);
      factGroup.set(row.id, op.group);
    }
  }
  for (const op of collapsed) {
    if (!op.group || op.module !== 'memory') continue;
    const row = (op.after ?? op.before) as Record<string, MindValue> | null;
    if (!row) continue;
    if (op.op === 'memory_facts') {
      if (typeof row.record_path === 'string') unionGroup(recordGroup.get(row.record_path), op.group);
      if (typeof row.superseded_by === 'string') unionGroup(factGroup.get(row.superseded_by), op.group);
    } else if (op.op === 'memory_fact_evidence' && typeof row.fact_id === 'string') {
      unionGroup(factGroup.get(row.fact_id), op.group);
    } else if (op.op === 'memory_record_evidence' && typeof row.record_path === 'string') {
      unionGroup(recordGroup.get(row.record_path), op.group);
    } else if (op.op === 'memory_legacy_refs' && typeof row.fact_id === 'string') {
      unionGroup(factGroup.get(row.fact_id), op.group);
    }
  }

  const withUnifiedGroups = collapsed.map(op => {
    if (!op.group) return op;
    const root = findGroup(op.group);
    return { ...op, group: groupPrefix ? `${groupPrefix}:${root}` : root };
  });

  // Partition into upserts (after !== null) and deletes (after === null).
  const upserts = withUnifiedGroups.filter(op => op.after !== null);
  const deletes = withUnifiedGroups.filter(op => op.after === null);

  const recUpserts = upserts.filter(op => op.module === 'memory' && op.op === 'memory_records');
  const factUpserts = upserts.filter(op => op.module === 'memory' && op.op === 'memory_facts');
  const evUpserts = upserts.filter(op => op.module === 'memory' && op.op === 'memory_fact_evidence');
  const recEvUpserts = upserts.filter(op => op.module === 'memory' && op.op === 'memory_record_evidence');
  const legUpserts = upserts.filter(op => op.module === 'memory' && op.op === 'memory_legacy_refs');
  const otherUpserts = upserts.filter(
    op =>
      op.module !== 'memory' ||
      ![
        'memory_records',
        'memory_facts',
        'memory_fact_evidence',
        'memory_record_evidence',
        'memory_legacy_refs',
      ].includes(op.op),
  );

  // Topologically sort memory_facts upserts so any fact referenced by `superseded_by` appears BEFORE the fact referencing it (#17).
  const factById = new Map<string, Op>();
  for (const op of factUpserts) {
    const id = String((op.after as Record<string, MindValue>).id);
    factById.set(id, op);
  }
  const orderedFacts: Op[] = [];
  const state = new Map<string, 'visiting' | 'visited'>();
  const visitFact = (id: string) => {
    const s = state.get(id);
    if (s === 'visited' || s === 'visiting') return;
    state.set(id, 'visiting');
    const op = factById.get(id);
    if (op) {
      const targetId = (op.after as Record<string, MindValue>).superseded_by;
      if (typeof targetId === 'string' && factById.has(targetId)) {
        visitFact(targetId);
      }
      orderedFacts.push(op);
    }
    state.set(id, 'visited');
  };
  for (const op of factUpserts) {
    visitFact(String((op.after as Record<string, MindValue>).id));
  }

  // Order deletes in reverse FK order.
  const deleteRank = (op: Op): number => {
    if (op.module !== 'memory') return 0;
    switch (op.op) {
      case 'memory_legacy_refs':
        return 1;
      case 'memory_record_evidence':
        return 2;
      case 'memory_fact_evidence':
        return 3;
      case 'memory_facts':
        return 4;
      case 'memory_records':
        return 5;
      default:
        return 0;
    }
  };
  const orderedDeletes = [...deletes].sort((a, b) => deleteRank(a) - deleteRank(b));

  return [
    ...otherUpserts,
    ...recUpserts,
    ...orderedFacts,
    ...evUpserts,
    ...recEvUpserts,
    ...legUpserts,
    ...orderedDeletes,
  ];
}
