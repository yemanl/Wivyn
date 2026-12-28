# ADR-0034: Refactor memory directly to journaled typed memory with write-time deduplication, provenance gating, and secret guards

> **Accepted** Replace legacy graph memory, standing orders, and legacy self/introspection-evidence memory paths directly with a fixed four-type memory model (`world`, `user_profile`, `behavior`, `workstream`) inside `memory.sqlite` committed through the Pulse mind journal—with no compatibility bridge or data migration, write-time deduplication, bitemporal fact history, distinctive-term recall with substring fallback, bounded always-on prompt injection, M3 provenance write gates, deterministic secret/PII blocking, and simplified deduplicate-and-expire sleep consolidation.

## Context

Wivyn has a durable mind substrate across four Core-owned SQLite databases coordinated by a single Pulse changeset journal ([ADR-0022](0022-mind.md), [ADR-0024](0024-journal-row-projection.md), [`docs/architecture/mind.md`](../architecture/mind.md)), plus durable five-kind input provenance from Milestone M3 ([ADR-0032](0032-feedback-provenance.md)) and event-driven routines from Milestone M4 ([ADR-0033](0033-routines.md)). The legacy memory and standing-order architecture fell short of reliable persistent personal-agent memory in seven concrete ways:

1. **Missing entity and workstream structure**: Legacy `memory.sqlite` stored untyped graph nodes (`episode`, `concept`, `belief`, `procedure`) keyed by opaque UUIDs. There was no first-class record per person/place/organization (canonical name, kind, aliases, owner relationship, inter-entity links) and no per-workstream container for long-running goals, dated decisions/plan changes with reasons, exact-value outcomes, and workstream-local rules.
2. **Fragmented owner profile and behavioral rules**: Durable facts about the owner and rules for how Wivyn should behave were split across three disconnected stores—legacy graph `nodes` in `memory.sqlite`, legacy `self`/introspection-evidence memory paths, and `standing_orders` in `automations.sqlite` (outside the Mind journal).
3. **No write-time deduplication**: Legacy `memory/encoding.ts` assigned a fresh `randomUUID()` on every `add` proposal and never checked existing active records for exact or near duplicates, pushing all deduplication into heavy LLM sleep consolidation.
4. **Heavyweight, ID-bound temporal revisions**: Revising a legacy node required knowing an opaque UUID target and supplying an exact verbatim quote via `memory_revise`, rather than an ergonomic `memory_write` / `memory_forget` lifecycle where temporal correction is simply forgetting the old fact (setting `valid_until`) and writing the new one.
5. **No always-on typed prompt view or compact index**: Dynamic spreading-activation graph recall injected `<inner>` blocks only on owner submissions, while `automations` rendered `standing_orders` independently. Every turn needs bounded `user_profile` + `behavior` facts and a compact path-only index of `world` and `workstream` records in the system prompt, with full bodies fetched on demand.
6. **Incomplete provenance write gates**: Legacy memory and `standing_order_set` tools lacked uniform M3 provenance enforcement across `owner`, `routine`, `backgroundTask`, `pulse`, `internalFeedback`, and `delegation` turns—allowing non-owner turns to mutate owner profile or behavioral rules.
7. **Prose-only secret guidance**: Core lacked a deterministic guard blocking or redacting credentials, tokens, payment cards, street addresses, phone numbers, and email addresses across all write paths without leaking raw secret bytes into `memory.sqlite` or `pulse.sqlite`.

**Explicit owner architectural direction ("别做兼容，而是去重构")**: Rather than maintaining dual stores, compatibility bridges, legacy aliases, or migration backfills alongside typed memory, the owner explicitly directed a clean, direct refactor to typed memory—deleting all legacy memory graph, standing-order, and compatibility paths completely.

## Decision

Milestone M5 **replaces** legacy graph memory, `standing_orders`, and legacy `self`/introspection-evidence memory paths directly with **typed memory** as the sole durable memory model inside `memory.sqlite`, coordinated through Pulse's single changeset journal ([ADR-0022](0022-mind.md)), gated by M3 input provenance ([ADR-0032](0032-feedback-provenance.md)), and protected by a deterministic secret/PII guard.

**No legacy compatibility and no data migration**: There is no compatibility bridge, no `legacy_ref` column or table, no materialized legacy revisions, no `standing_orders` sync or prompt fallback, no redacted-trigger placeholders, no `typed-sleep-legacy`, and no startup migration backfill. Every caller—prompt assembly, model tools, pulse, sleep consolidation, routines, rewind/compensation, and `packages/protocol`—uses typed memory exclusively.

Core invariants remain intact: plain industry naming, fixed built-in modules with no plugin manager ([`docs/architecture/extensions.md`](../architecture/extensions.md)), no approval flows or permission ceilings ([ADR-0014](0014-v2-architecture.md)), Core-exclusive SQLite ownership ([ADR-0019](0019-native-core.md)), four Mind stores under one journal ([ADR-0022](0022-mind.md)), and typed-memory-only protocol definitions in `packages/protocol` with `Protocol.generated.swift` regenerated (no macOS UI work beyond the generated protocol).

### 1. Fixed typed memory taxonomy and record paths

Typed memory has exactly **four closed types** (`TypedMemoryType = 'world' | 'user_profile' | 'behavior' | 'workstream'`). Facts that do not fit any of these four types are **not persisted** in typed memory (rejected with `unsupported_memory_type` or omitted during extraction—never placed in a catch-all bucket).

| Type | Cardinality | Canonical path format | Required `meta` on write | What belongs here |
| --- | --- | --- | --- | --- |
| `world` | One record per entity | `world/<entityKind>/<slug>` (e.g. `world/person/alice-chen`, `world/organization/acme-corp`, `world/place/shanghai-office`) | `meta.path` OR (`meta.kind` in `'person' \| 'place' \| 'organization'` + `meta.name`); optional `meta.aliases` | People, places, and organizations: canonical full name, aliases/handles/abbreviations, role, relationship to owner, inter-entity associations, durable attributes. |
| `user_profile` | Singleton | `user_profile/owner` | None (`meta.path`, if passed, must be `user_profile/owner`) | Long-term facts about the owner: name, role, city/region (never street address), timezone, family, durable background. |
| `behavior` | Singleton | `behavior/rules` | None (`meta.path`, if passed, must be `behavior/rules`) | Long-term rules and corrections from the owner governing tone, language, formatting, communication style, workflows, and standing operational conventions. |
| `workstream` | One record per workstream | `workstream/<slug>` (e.g. `workstream/wivyn-m5-typed-memory`, `workstream/q4-tax-filing`) | `meta.path` OR `meta.name`; optional `meta.aliases`, `meta.goal`, `meta.lifecycleStatus` | Named long-running matters with goals and lifecycles (`active`, `paused`, `completed`, `archived`): goal statements, every decision or plan change (with date and reason), final outcomes with exact values, and workstream-specific rules. |

**Canonical slug and record resolution rules**:

- **Slugification**: Apply Unicode `NFKC`, lowercase ASCII letters (`toLocaleLowerCase('en')`), keep Unicode letters/digits (`\p{L}\p{N}`) so CJK names produce readable paths (e.g. `world/person/张三`, `workstream/季度报税`), collapse runs of whitespace/punctuation to `-`, trim leading/trailing `-`, and cap at 80 characters. If stripping produces an empty string, reject with `invalid_record_name`.
- **Deterministic record lookup before creation**:
  - `user_profile` always resolves to `user_profile/owner`; `behavior` always resolves to `behavior/rules`. Both singleton rows are lazily created on first write inside the same changeset.
  - `world` resolves in strict order: (1) exact `meta.path` if provided (validating `entity_kind` match if also given); (2) active `world` record of the same `meta.kind` whose normalized `name` equals `normalizeName(meta.name)`; (3) unambiguous single active `world` record of the same `meta.kind` whose normalized `aliases` contains `normalizeName(meta.name)` (if multiple records share an alias, do not merge—create or require disambiguation via `meta.path` or full `meta.name`); (4) otherwise create `world/<kind>/<slug>`.
  - `workstream` resolves in the same order across `workstream` records (exact `meta.path` -> exact normalized `name` -> unambiguous normalized `alias` -> create `workstream/<slug>`).
  - When a write resolves an existing `world` or `workstream` record and supplies new `meta.aliases`, `meta.goal`, or `meta.lifecycleStatus`, update `memory_records` in the same changeset (unioning normalized unique aliases, capped at 32 per record).

**No legacy graph coexistence**:

- Legacy graph tables (`nodes`, `edges`, `triggers`, `evidence`, `cue_embeddings`) and legacy `self`/introspection-evidence memory paths are deleted. Typed memory (`memory_records`, `memory_facts`, `memory_fact_evidence`, `memory_record_evidence`, plus `tombstones`) is the sole durable memory model in `memory.sqlite`.

### 2. Storage location, SQL schema, and Mind journal consistency

Typed memory is the sole schema inside **`memory.sqlite`** ([`apps/core/src/modules/memory/store.ts`](../../apps/core/src/modules/memory/store.ts)), owned exclusively by the `memory` module. Keeping typed memory inside `memory.sqlite` preserves the four-store topology of [ADR-0022](0022-mind.md) (`MindModule = 'memory' | 'emotion' | 'self' | 'pulse'`, [`packages/protocol/src/modules/mind.ts`](../../packages/protocol/src/modules/mind.ts)) and allows atomic SQLite transactions across typed records, facts, evidence, tombstones, and derived lexical indexes.

#### 2.1 Authoritative SQL schema (`memory.sqlite`)

`memory.sqlite` contains **only** the typed-memory domain tables (`memory_records`, `memory_facts`, `memory_fact_evidence`, `memory_record_evidence`), the hard-forget/rewind `tombstones` barrier table, the derived FTS/bigram virtual tables, and the Mind journal's `applied` table. Legacy `nodes`, `edges`, `triggers`, `evidence`, `cue_embeddings`, `nodes_fts`, `nodes_bi`, and `legacy_ref` columns/indexes are removed:

```sql
CREATE TABLE memory_records (
  path TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK(type IN ('world','user_profile','behavior','workstream')),
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  entity_kind TEXT CHECK(
    (type = 'world' AND entity_kind IN ('person','place','organization'))
    OR (type <> 'world' AND entity_kind IS NULL)
  ),
  aliases TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(aliases)),
  goal TEXT,
  lifecycle_status TEXT NOT NULL DEFAULT 'active'
    CHECK(lifecycle_status IN ('active','paused','completed','archived')),
  summary TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX memory_records_type_status
  ON memory_records(type, lifecycle_status, updated_at DESC, path);

CREATE TABLE memory_facts (
  id TEXT PRIMARY KEY,
  record_path TEXT NOT NULL REFERENCES memory_records(path),
  type TEXT NOT NULL CHECK(type IN ('world','user_profile','behavior','workstream')),
  fact TEXT NOT NULL,
  normalized_fact TEXT NOT NULL,
  tokens_json TEXT NOT NULL CHECK(json_valid(tokens_json)),
  fact_date TEXT NOT NULL,
  valid_from INTEGER NOT NULL,
  valid_until INTEGER,
  status TEXT NOT NULL CHECK(status IN ('active','superseded','forgotten','archived')),
  superseded_by TEXT REFERENCES memory_facts(id),
  provenance_origin TEXT NOT NULL
    CHECK(provenance_origin IN ('owner','backgroundTask','routine','pulse','internalFeedback','sleep')),
  source TEXT NOT NULL
    CHECK(source IN ('told','observed','inferred','reflected')),
  confidence REAL NOT NULL CHECK(confidence BETWEEN 0 AND 1),
  scope TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  forgotten_at INTEGER,
  forget_reason TEXT
);

CREATE INDEX memory_facts_record_status
  ON memory_facts(record_path, status, valid_from DESC, id);
CREATE INDEX memory_facts_type_status
  ON memory_facts(type, status, valid_from DESC, id);
CREATE INDEX memory_facts_record_norm
  ON memory_facts(record_path, status, normalized_fact);

CREATE TABLE memory_fact_evidence (
  fact_id TEXT NOT NULL REFERENCES memory_facts(id),
  conversation_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  provenance_origin TEXT NOT NULL
    CHECK(provenance_origin IN ('owner','backgroundTask','routine','pulse','internalFeedback','sleep')),
  role TEXT NOT NULL CHECK(role IN ('owner','wivyn','system')),
  quote TEXT NOT NULL,
  start INTEGER NOT NULL DEFAULT 0,
  end INTEGER NOT NULL DEFAULT 0 CHECK(end >= start),
  attestation TEXT NOT NULL DEFAULT 'direct' CHECK(attestation IN ('direct','inherited')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY(fact_id, conversation_id, request_id, role, start)
);

CREATE INDEX memory_fact_evidence_turn
  ON memory_fact_evidence(conversation_id, request_id);

CREATE TABLE memory_record_evidence (
  record_path TEXT NOT NULL REFERENCES memory_records(path),
  field TEXT NOT NULL CHECK(field IN ('record','name','alias','goal','lifecycle','summary')),
  value TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(record_path, field, value, conversation_id, request_id)
);

CREATE INDEX memory_record_evidence_turn
  ON memory_record_evidence(conversation_id, request_id);

CREATE TABLE tombstones (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK(scope IN ('turns')),
  spans TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
```

#### 2.2 Derived search indexes (non-journaled, rebuildable)

Maintained synchronously by SQLite triggers inside `rowParticipant` apply transactions:

```sql
CREATE VIRTUAL TABLE memory_facts_fts USING fts5(
  record_path,
  record_name,
  record_aliases,
  fact,
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE VIRTUAL TABLE memory_facts_bi USING fts5(
  record_meta,
  fact_bi,
  tokenize = 'unicode61'
);

CREATE VIRTUAL TABLE memory_facts_fts_vocab USING fts5vocab(memory_facts_fts, 'instance');
CREATE VIRTUAL TABLE memory_facts_bi_vocab USING fts5vocab(memory_facts_bi, 'instance');
```

- Triggers on `memory_facts` (`AFTER INSERT`, `AFTER UPDATE`, `AFTER DELETE`) join `memory_records` on `record_path` to populate `memory_facts_fts` (with `rowid = memory_facts.rowid`) and `memory_facts_bi` (via the deterministic SQL function `cjk_bigrams`).
- An `AFTER UPDATE OF name, aliases ON memory_records` trigger refreshes the `memory_facts_fts` / `memory_facts_bi` entries for all facts belonging to that `record_path` so newly added aliases are immediately searchable.
- These virtual tables are derived indexes only: they are never logged as journal `Op`s and can be rebuilt from `memory_records` + `memory_facts`.
- Legacy `nodes_fts`, `nodes_bi`, `cue_embeddings`, and all graph activation/embedding pipelines are deleted; recall relies exclusively on distinctive-word lexical overlap and case-insensitive substring fallback.

#### 2.3 Mind journal, Merkle digests, and ADR-0024 compliance

- **Participant table registration**: `memoryTables` in [`apps/core/src/modules/memory/store.ts`](../../apps/core/src/modules/memory/store.ts) registers **only** `memory_records`, `memory_facts`, `memory_fact_evidence`, `memory_record_evidence`, and `tombstones`. Every typed-memory mutation produces `Op` records through `memoryOp(...)` and commits through Pulse's `MindLog.commit(...)` ([`apps/core/src/modules/pulse/log.ts`](../../apps/core/src/modules/pulse/log.ts)). `memory_fact_evidence.attestation` (`'direct' | 'inherited'`) distinguishes independently sufficient testimony from contextual or carried-forward refinement lineage; `memory_record_evidence` tracks per-field provenance (`record`, `name`, `alias`, `goal`, `lifecycle`, `summary`) so hard erasure removes or reconstructs record metadata supported solely by erased turns; and `tombstones` records append-only turn barriers (`scope = 'turns'`, JSON-serialized `spans` of `[conversation_id, request_id]` pairs).
- **Crash recovery and replay**: Because `changesets` in `pulse.sqlite` is the single commit point ([ADR-0022](0022-mind.md)), any crash between journal append and `memory.sqlite` apply converges deterministically on startup replay via `rowParticipant` ([`apps/core/src/runtime/mind-rows.ts`](../../apps/core/src/runtime/mind-rows.ts)).
- **Schema evolution ([ADR-0024](0024-journal-row-projection.md))**: New proposals are validated against the full column set in `rowParticipant.validate`, while historical committed rows project surviving columns with `NULL` for future appended nullable columns.
- **Tamper-digest integrity**: `rowMerkle` ([`apps/core/src/runtime/mind-merkle.ts`](../../apps/core/src/runtime/mind-merkle.ts)) computes table digests strictly over the typed-memory `memoryTables` schema.
- **Changeset visibility**:
  - Register `memory_records` (`['path', 'type', 'name', 'entity_kind', 'lifecycle_status', 'goal', 'summary']`), `memory_facts` (`['record_path', 'type', 'fact', 'fact_date', 'status', 'provenance_origin', 'source', 'forget_reason']`), `memory_fact_evidence` (`['fact_id', 'conversation_id', 'request_id', 'provenance_origin', 'role', 'quote']`), `memory_record_evidence` (`['record_path', 'field', 'value', 'conversation_id', 'request_id']`), and `tombstones` (`['scope']`) in `visibleFields` in [`apps/core/src/modules/pulse/views.ts`](../../apps/core/src/modules/pulse/views.ts) (removing legacy `nodes`, `edges`, `triggers`, `evidence`, and materialized legacy revisions).
  - Changeset origins and kinds map cleanly to typed-memory operations:
    - `memory_write` tool -> `origin: 'tool'`, `kind: 'memory_write'`, `summary: "memory_write <taskId>:<callId>"`
    - `memory_forget` tool -> `origin: 'tool'`, `kind: 'memory_forget'`, `summary: "memory_forget <taskId>:<callId>"`
    - Owner RPCs (`memory.writeFact` / `memory.forgetFact`) -> `origin: 'owner'`, `kind: 'owner_revise'`
    - Hard evidence erasure (`pulse.forget` / `rewind` erase) -> `origin: 'owner' | 'rewind'`, `kind: 'forget'`
    - Introspection / sleep -> `kind: 'introspect'` / `kind: 'sleep_consolidate'`

### 3. Self-contained facts, write-time deduplication, and temporal correction

#### 3.1 Fact shape and normalization

Every persisted `fact` must be a **self-contained single sentence** that remains intelligible without surrounding chat context (e.g. `"Alice Chen is VP of Engineering at Acme Corp and reports to the CEO."` rather than `"She is VP there."`).

Validation and normalization rules ([`apps/core/src/modules/memory/typed-normalize.ts`](../../apps/core/src/modules/memory/typed-normalize.ts)):

1. Trim leading/trailing whitespace; collapse internal newlines, tabs, and repeated whitespace to a single ASCII space.
2. Require `1 <= fact.length <= 1000`. Reject bullet lists (`\n- `, `\n* `, numbered multi-item lists) and multi-sentence dumps (more than 2 terminal sentence boundaries outside abbreviations, decimals, version numbers, URLs, or dates) with `fact_must_be_single_sentence`.
3. `normalizeFact(fact)`:
   - Apply Unicode `NFKC` and `toLocaleLowerCase('en')`.
   - Normalize curly quotes/dashes to ASCII equivalents, strip leading/trailing terminal punctuation (`.`, `。`, `!`, `！`, `;`, `；`), strip redundant internal punctuation except characters significant inside values/IDs (`.`, `-`, `_`, `/`, `#`, `%`, `$`, `€`, `¥`, `:`), and collapse whitespace. Preserve question marks so an interrogative cannot attest a directive.
4. `extractCanonicalTokens(fact)`:
   - Extract Unicode alphanumeric/identifier tokens (`[\p{L}\p{N}]+(?:[._:/#-][\p{L}\p{N}]+)*`), lowercased, removing a small English stopword set (`the`, `a`, `an`, `is`, `are`, `was`, `were`, `be`, `of`, `to`, `in`, `on`, `for`, `with`, `at`, `by`, `as`, `that`, `this`) for similarity scoring (never removed from `normalized_fact`).
   - Extract CJK bigrams via [`bigrams()`](../../apps/core/src/modules/memory/typed-normalize.ts) plus standalone single CJK characters where a CJK run has length 1.
   - Persist the sorted unique token list in `tokens_json` for fast write-time near-dedup and recall scoring.

#### 3.2 Write-time deduplication within a record

On every `memory_write` (and introspection write), Core compares the incoming fact against all **`status = 'active'`** facts sharing the resolved `record_path`:

1. **Exact duplicate (`existing.normalized_fact === incoming.normalized_fact`)**:
   - Do **not** create a new `memory_facts` row.
   - Update `existing.updated_at = now` and `existing.confidence = Math.max(existing.confidence, incoming.confidence)` (never downgrading `provenance_origin = 'owner'` to a non-owner origin).
   - Append a new `memory_fact_evidence` row if this `(conversation_id, request_id, role, start)` is not already recorded on `existing.id`.
   - Return `{ action: 'dedup_exact', recordPath, factId: existing.id }`.
2. **Near-duplicate detection with value/negation conflict guard**:
   - For each active fact `existing` in the same `record_path`, compute:
     - Token Jaccard similarity `J = |A ∩ B| / |A ∪ B|`
     - Containment overlap `C = |A ∩ B| / min(|A|, |B|)`
     - Character-trigram Dice coefficient `D` (for short or CJK-heavy sentences where token count `< 5`).
   - **Critical value & polarity guard** (prevents silently swallowing temporal changes or exact-value updates):
     - Extract critical value tokens (numbers, percentages, currency amounts, dates `YYYY-MM-DD`, semver strings, issue/PR/ADR IDs) and negation markers (`not`, `no`, `never`, `don't`, `doesn't`, `won't`, `cannot`, `stopped`, `left`, `former`, `不`, `没`, `没有`, `不要`, `不再`, `已离职`, `停止`).
     - If `criticalValues(existing) !== criticalValues(incoming)` or `negationPolarity(existing) !== negationPolarity(incoming)`: **do NOT treat as a near-duplicate.**
       - For `workstream` dated decisions/outcomes, distinct dates or values naturally coexist as separate facts (or if identical non-value stem with conflicting value, return a non-destructive `conflictHint: { existingFactId, existingFact, factDate }` alongside the result so the model can explicitly call `memory_forget` + `memory_write`).
   - When critical values and negation polarity **match** AND `(J >= 0.82 || (C >= 0.90 && min(|A|, |B|) >= 4) || (min(|A|, |B|) < 5 && D >= 0.85))`:
     - **Case 2a (equivalent wording, no strictly new detail)**: Keep `existing` active, attach new `memory_fact_evidence`, update `updated_at`, and return `{ action: 'dedup_near_merged', recordPath, factId: existing.id }`.
     - **Case 2b (incoming strictly refines existing: `C >= 0.90`, `|incoming| > |existing|`, and provenance permits modifying `existing`—e.g. non-owner cannot supersede an `owner` fact)**: Insert the richer `incoming` fact, transition `existing` to `status = 'superseded'`, `valid_until = now`, `superseded_by = newId`, carry forward `existing`'s `memory_fact_evidence` rows onto `newId`, and return `{ action: 'dedup_near_refined', recordPath, factId: newId, supersededFactId: existing.id }`.

#### 3.3 Temporal correction vs hard evidence erasure

Typed memory **never silently overwrites** a fact's text in place:

- **Temporal correction (`memory_forget` + `memory_write`)**:
  - `memory_forget` transitions the matched active fact to `status = 'forgotten'`, sets `valid_until = now`, `forgotten_at = now`, `forget_reason = meta?.reason ?? 'explicit_forget'`, and keeps the row in `memory_facts`.
  - The caller then writes the updated truth via `memory_write`, creating a new active fact with `valid_from = now` and `valid_until = NULL`.
  - Active recall and prompt injection exclude `forgotten` and `superseded` facts, while historical queries (`includeHistorical: true` or `before`) reveal **what used to be true and until when** (`validFrom`..`validUntil`).
- **Hard privacy/rewind erasure (`pulse.forget` / `rewind` erase mode)**:
  - Distinct from temporal correction: when the owner invokes hard erasure or rewinds turns with `mode: 'erase'` ([`apps/core/src/modules/pulse/forget.ts`](../../apps/core/src/modules/pulse/forget.ts), [`apps/core/src/modules/pulse/rewind.ts`](../../apps/core/src/modules/pulse/rewind.ts)), [`memory/forgetting.ts`](../../apps/core/src/modules/memory/forgetting.ts) queries `memory_fact_evidence` for the tombstoned turns, deletes those `memory_fact_evidence` rows, detaches any `superseded_by` references, deletes any `memory_facts` row whose sole supporting evidence was the tombstoned turns (cleaning up empty orphaned records where appropriate), and writes a `tombstones` barrier so future introspection cannot reintroduce them.
  - For `rewind` with `mode: 'remember'`, typed facts backed solely by rewound turns reduce `confidence = confidence * 0.7` rather than being deleted.
  - Rewind and compensation (`pulse.revert`, `pulse.revertSleep`) operate exclusively on typed-memory journal ops; there are no legacy `nodes`/`evidence` paths or materialized legacy revisions.

### 4. Tools, recall ranking, and typed-memory-only protocol contracts

#### 4.1 Model tools

`memory_write` and `memory_forget` live in [`apps/core/src/modules/pulse/tools.ts`](../../apps/core/src/modules/pulse/tools.ts) (root-only via `pulse.rootOnly = true`, committing through `MindLog.commit(...)` with `changesets_tool_key` idempotency on `<toolName> <taskId>:<callId>`). `memory_recall` and `session_search` live on the `memory` module ([`apps/core/src/modules/memory/index.ts`](../../apps/core/src/modules/memory/index.ts)).

Legacy tools (`memory_remember`, `memory_revise`, and `standing_order_set`) are **deleted** with no deprecated aliases.

1. **`memory_write`** (`replay: 'safe'`, `mutatesState: true`, `effect: 'none'`):
   ```ts
   {
     type: 'world' | 'user_profile' | 'behavior' | 'workstream',
     fact: string, // 1..1000 chars, self-contained single sentence
     meta?: {
       path?: string,                                      // optional canonical path
       kind?: 'person' | 'place' | 'organization',         // required for world unless path matches existing
       name?: string,                                      // required for world/workstream unless path matches existing
       aliases?: string[],                                 // max 16 alternate names/handles/abbreviations
       goal?: string,                                      // optional workstream goal (max 500 chars)
       lifecycleStatus?: 'active' | 'paused' | 'completed' | 'archived', // workstream only
       date?: string,                                      // optional YYYY-MM-DD; defaults to localDay(now).date
       validUntil?: string,                                // optional YYYY-MM-DD or ISO-8601 expiration timestamp
       scope?: string,                                     // optional project cwd or applicability scope
       quote?: string,                                     // optional supporting verbatim quote from active turn
     }
   }
   ```
   - Returns JSON: `{ changesetId, action: 'written' | 'dedup_exact' | 'dedup_near_merged' | 'dedup_near_refined' | 'blocked_secret' | 'rejected', recordPath?, factId?, supersededFactId?, conflictHint?, redacted?, message? }`.
   - When `action === 'blocked_secret'`, nothing is written to `memory.sqlite` and no raw secret enters `pulse.sqlite`; `message` explicitly states `"saved elsewhere"` (Section 7).

2. **`memory_forget`** (`replay: 'safe'`, `mutatesState: true`, `effect: 'none'`):
   ```ts
   {
     type: 'world' | 'user_profile' | 'behavior' | 'workstream',
     fact: string, // exact fact text to invalidate
     meta?: {
       path?: string,
       kind?: 'person' | 'place' | 'organization',
       name?: string,
       reason?: string, // max 200 chars
     }
   }
   ```
   - Matching is strict: narrows to `meta.path` (or resolved `meta.name`/`meta.kind`) when supplied, else searches active facts with matching `type`. Matches exact `fact` first, then `normalized_fact === normalizeFact(input.fact)`.
   - Never deletes a merely similar fact: returns `{ status: 'not_found' }` on 0 matches, `{ status: 'ambiguous', candidates: [{ recordPath, fact, factDate }] }` on >1 matches across records, or `{ changesetId, status: 'forgotten', recordPath, factId, validFrom, validUntil }` on a unique match.

3. **`memory_recall`** ([`apps/core/src/modules/memory/index.ts`](../../apps/core/src/modules/memory/index.ts), `replay: 'safe'`, `effect: 'none'`):
   ```ts
   {
     query?: string,              // 1..2000 chars; required unless `path` is provided
     path?: string,               // open one record by canonical path (e.g. 'world/person/alice-chen')
     type?: 'world' | 'user_profile' | 'behavior' | 'workstream',
     within?: string,             // exact record path or prefix (e.g. 'world/person', 'workstream/wivyn-m5')
     after?: string,              // YYYY-MM-DD or ISO-8601 datetime (inclusive lower bound)
     before?: string,             // YYYY-MM-DD or ISO-8601 datetime (inclusive upper bound)
     limit?: number,              // integer 1..100, default 20
     includeHistorical?: boolean, // default false; when true, includes forgotten/superseded facts with validUntil
   }
   ```
   - **Open-by-path mode**: When `path` is provided (with or without `query`), opens that `memory_records` row directly, returning record metadata (`path`, `type`, `name`, `entityKind`, `aliases`, `goal`, `lifecycleStatus`, `summary`, `updatedAt`) and its matching facts (filtered by `query`, `after`, `before`, `includeHistorical`, `limit`). Every fact carries `date` (`fact_date`), `type`, `recordPath`, `fact`, `status`, `validFrom`, `validUntil`, and `provenanceOrigin`.
   - **Query retrieval and distinctive-word overlap ranking**:
     1. Parse query into distinct word tokens, CJK bigrams, and raw identifier/abbreviation tokens (`len < 3`, uppercase abbreviations like `CTO`/`NYC`/`Q4`/`UI`, or tokens with digits/punctuation like `PR-155`, `ADR-0034`, `v1.12.0`).
     2. Gather candidates from `memory_facts_fts` (covering `record_path`, `record_name`, `record_aliases`, `fact`) and `memory_facts_bi` (CJK bigrams).
     3. **Case-insensitive substring fallback**: Whenever any query token is short (`< 3` code points), contains digits/hyphens/slashes/underscores, or FTS returns fewer than `limit` candidates, also scan eligible rows with case-insensitive substring matching (`instr(lower(haystack), lower(term)) > 0`) over `record_path || ' ' || record_name || ' ' || record_aliases || ' ' || fact`. This guarantees reliable retrieval of IDs, short codes, and abbreviations that FTS tokenizers or trigram indexes miss.
     4. **Distinctive-word (IDF) scoring**: For each matched query term `t`, look up document frequency `df(t)` across active facts (from `memory_facts_fts_vocab` / `memory_facts_bi_vocab` or candidate-set fallback for substring-only terms) over corpus size `N`, and compute `idf(t) = ln(1 + (N - df(t) + 0.5) / (df(t) + 0.5))`. Rank each candidate by:
        `score = sum_{t in query ∩ factTokens} idf(t) + 1.25 * sum_{t in query ∩ recordMetaTokens} idf(t) + substringBonus`
        where `recordMetaTokens` combines tokens from `record_path`, `record_name`, and `record_aliases` (so naming the entity, record path, or workstream boosts its facts), and `substringBonus` rewards exact case-insensitive ID/abbreviation matches (`+1.5` per matched raw ID/short term). Break ties deterministically by matched distinctive term count DESC, `valid_from` DESC, `record_path` ASC, `id` ASC.
     5. Apply filters (`type`, `within` matching `record_path = within OR record_path LIKE within || '/%'`, `after`, `before`, `includeHistorical`, `limit`).
     6. **Child subagent scoping**: When `isChild` is true, `memory_recall` automatically excludes `user_profile`, restricting results to `workstream`, `behavior`, and `world`.

#### 4.2 Typed-memory-only protocol contracts (`packages/protocol`)

Protocol definitions in [`packages/protocol/src/modules/memory.ts`](../../packages/protocol/src/modules/memory.ts), [`packages/protocol/src/modules/mind.ts`](../../packages/protocol/src/modules/mind.ts), and [`packages/protocol/src/modules/automations.ts`](../../packages/protocol/src/modules/automations.ts) are refactored directly to typed memory only, and `Protocol.generated.swift` is regenerated (`pnpm swift`):

- **Removed legacy protocol definitions**:
  - Delete legacy graph schemas (`NodeKindSchema`, `NodeSourceSchema`, `EdgeKindSchema`, `NodeSummarySchema`, `NodeViewSchema`, `EdgeViewSchema`, `EvidenceViewSchema`) and legacy graph RPC methods (`memory.nodes`, `memory.node`, `memory.revise`, legacy node `memory.forget`).
  - Delete legacy `standing_orders` schemas and RPC methods (`automations.standingOrders`, `automations.upsertStandingOrder`, `automations.deleteStandingOrder`).
  - Remove `'migration'` from `TypedFactProvenanceSchema` and `'migrated'` from `TypedFactSourceSchema`.
  - Update `ChangesetKindSchema` to typed-memory kinds (`memory_write`, `memory_forget`) and drop retired graph-only kinds (`memory_remember`, `memory_revise`, `weave_cues`, `prune_cues`).
- **Typed-memory-only schemas** (all compatible with [`packages/protocol/src/swift.ts`](../../packages/protocol/src/swift.ts)):
  - `TypedMemoryTypeSchema = z.enum(['world', 'user_profile', 'behavior', 'workstream'])`
  - `WorldEntityKindSchema = z.enum(['person', 'place', 'organization'])`
  - `WorkstreamLifecycleStatusSchema = z.enum(['active', 'paused', 'completed', 'archived'])`
  - `TypedFactStatusSchema = z.enum(['active', 'superseded', 'forgotten', 'archived'])`
  - `TypedFactProvenanceSchema = z.enum(['owner', 'backgroundTask', 'routine', 'pulse', 'internalFeedback', 'sleep'])`
  - `TypedFactSourceSchema = z.enum(['told', 'observed', 'inferred', 'reflected'])`
  - `TypedRecordSummarySchema`, `TypedRecordViewSchema`, `TypedFactViewSchema`, `TypedRecallHitSchema`
- **Typed-memory-only `memory` contract methods**:
  - `memory.records`: `{ type?, within?, includeArchived?, cursor? }` -> `{ records: TypedRecordSummary[], next: MindCursor | null }`
  - `memory.record`: `{ path, includeHistorical?, cursor? }` -> `{ record: TypedRecordView, facts: TypedFactView[], next: MindCursor | null }`
  - `memory.recall`: `{ query?, path?, type?, within?, after?, before?, limit?, includeHistorical? }` -> `{ record: TypedRecordView | null, hits: TypedRecallHit[] }`
  - `memory.writeFact`: `{ type, fact, meta? }` -> `{ changesetId: MindId | null, action, recordPath?, factId?, supersededFactId?, redacted?, message? }`
  - `memory.forgetFact`: `{ type, fact, meta? }` -> `{ changesetId: MindId | null, status, recordPath?, factId? }`
- **Scope boundary**: No permission/approval protocol features; no macOS UI work beyond regenerating `Protocol.generated.swift`.

### 5. Prompt injection and size budgets

Typed memory is injected via the always-on system prompt section **`section('typed_memory', ...)`** on the `memory` module ([`apps/core/src/modules/memory/index.ts`](../../apps/core/src/modules/memory/index.ts)). Because `memory` is installed immediately after `context` in [`apps/core/src/modules/index.ts`](../../apps/core/src/modules/index.ts), its section sits right after `wivyn` / `reply` / `soul` / `project` / `environment`.

**Why a module `section` in the system prompt?**

1. **Every turn receives it**: Routine turns (`admitRoutineTrigger`), background-task report turns (`admitInternalReport`), pulse exploration turns, and interactive owner turns all receive module system prompt sections—ensuring `behavior` rules, `user_profile` context, and the bounded record-path index are always present.
2. **Prompt cache stability**: `user_profile`, `behavior`, and the path index change far less often than user messages, preserving provider prompt-cache prefixes.
3. **Immediate forgetting**: Because the section renders fresh from `memory.sqlite` before each request rather than being copied into chat history, calling `memory_forget` or `pulse.forget` immediately removes a fact from the very next request without leaving stale copies in history or risking compaction reintroduction.
4. **No legacy graph `<inner>` or `standing_orders` duplication**: Legacy spreading-activation graph recall in `pulse/input.ts` and the legacy `standing_orders` prompt section/fallback in `automations` are deleted. `section('typed_memory', ...)` is the sole prompt projection for owner profile, behavioral rules, and the record index.

**Exact rendered layout and strict size cap (`TYPED_MEMORY_TOKEN_BUDGET = 1_600` tokens / `MAX_TYPED_MEMORY_CHARS = 6_400` chars)**:

Budget is allocated in strict priority order using [`estimateTokens`](../../apps/core/src/runtime/mind-tokens.ts) so a large entity/workstream catalog can never crowd out owner rules or profile facts:

1. **Header & tool guidance (~60 tokens)**: Brief instruction naming `memory_recall({ path })` / `memory_recall({ query })`, `memory_write`, and `memory_forget`, and reminding that secrets/PII are never stored in memory.
2. **`behavior` facts (Priority 1 — up to 600 tokens)**: All active `behavior` facts, formatted `- [YYYY-MM-DD] <fact>`, ordered deterministically (`valid_from DESC, id ASC`). Overflow appends `... (+N more behavior rules; use memory_recall({ path: "behavior/rules" }))`.
3. **`user_profile` facts (Priority 2 — up to 500 tokens; omitted for child subagents)**: All active `user_profile` facts, formatted `- [YYYY-MM-DD] <fact>`, ordered deterministically (`valid_from DESC, id ASC`). Overflow appends `... (+N more profile facts; use memory_recall({ path: "user_profile/owner" }))`.
4. **Compact path-only index of `workstream` and `world` records (Priority 3 — remaining budget, up to 440+ tokens, borrowing unused tokens from Priorities 1–2 while staying under the total `1_600`-token ceiling)**:
   - **Paths ONLY**—never fact bodies, aliases, or summaries.
   - Active/paused `workstream` paths (with `>= 1` active fact or explicit goal), ordered `updated_at DESC, path ASC` (e.g. `workstream/wivyn-m5-typed-memory, workstream/q4-tax-filing`).
   - Active `world` paths (with `>= 1` active fact), ordered `updated_at DESC, path ASC` (e.g. `world/person/alice-chen, world/organization/acme-corp`); omitted for child subagents, which receive `behavior` + `workstream` paths only.
   - Overflow appends `... (+N more; use memory_recall)`.

### 6. M3 provenance write gate

Typed memory enforces M3's five-kind durable provenance model ([ADR-0032](0032-feedback-provenance.md)) so that non-owner inputs can **never** masquerade as owner testimony or silently modify `user_profile` / `behavior`.

#### 6.1 Resolving verified provenance for active turns

[`conversations.activeTurnOf`](../../apps/core/src/modules/conversations/index.ts) / `conversations.provenanceOf(nativeId, taskId)` resolves verified provenance deterministically:

1. If `rootEntry.origin === 'pulse'` (exploration conversation in `Registry`), provenance is always `'pulse'`.
2. If the executing task is an M3 `onYield` continuation (`wivyn.feedback` / `byTaskId`, [ADR-0032](0032-feedback-provenance.md)), provenance is `'internalFeedback'` rather than the parent turn's `'owner'` origin.
3. If `selfEntry.parent` is present (subagent conversation), provenance is `'delegation'`.
4. Otherwise, provenance comes from the durable `Admissions.requests[].origin` (`'owner'`, `'routine'`, `'backgroundTask'`).

#### 6.2 Write and forget authorization matrix

| Verified provenance | `user_profile` (write/forget) | `behavior` (write/forget) | `world` (write/forget) | `workstream` (write/forget) | Stored `provenance_origin` | Default `source` |
| --- | --- | --- | --- | --- | --- | --- |
| `owner` (interactive turn) | Allowed | Allowed | Allowed | Allowed | `'owner'` | `'told'` |
| Owner RPC (`memory.writeFact` / `forgetFact`) | Allowed | Allowed | Allowed | Allowed | `'owner'` | `'told'` |
| `routine` | **Rejected** (`provenance_owner_required`) | **Rejected** (`provenance_owner_required`) | Allowed | Allowed | `'routine'` | `'observed'` |
| `backgroundTask` | **Rejected** (`provenance_owner_required`) | **Rejected** (`provenance_owner_required`) | Allowed | Allowed | `'backgroundTask'` | `'observed'` |
| `pulse` (exploration) | **Rejected** (`provenance_owner_required`) | **Rejected** (`provenance_owner_required`) | Allowed | Allowed | `'pulse'` | `'observed'` |
| `internalFeedback` (`onYield`) | **Rejected** (`provenance_owner_required`) | **Rejected** (`provenance_owner_required`) | **Rejected** (`internal_feedback_read_only`) | **Rejected** (`internal_feedback_read_only`) | — | — |
| `delegation` (child subagent) | **Rejected** (`root_turn_required`) | **Rejected** (`root_turn_required`) | **Rejected** (`root_turn_required`) | **Rejected** (`root_turn_required`) | — | — |
| `sleep` (consolidation) | Deduplicate exact/near duplicates & expire past `valid_until` only | Deduplicate exact/near duplicates & expire past `valid_until` only | Deduplicate exact/near duplicates & expire past `valid_until` only | Deduplicate exact/near duplicates & expire past `valid_until` only | Preserves existing fact's `provenance_origin` | Preserves existing `source` |

Additional provenance invariants:

- **No silent downgrade or cross-origin overwrite**: A non-owner turn (`routine`, `backgroundTask`, `pulse`) cannot `memory_forget` or `dedup_near_refined`-supersede a `world`/`workstream` fact if doing so would forge `'owner'` provenance; its own writes are always stamped with its true `provenance_origin` (`'routine'`, `'backgroundTask'`, `'pulse'`).
- **Defense in depth across three layers**:
  1. **Tool layer** ([`apps/core/src/modules/pulse/tools.ts`](../../apps/core/src/modules/pulse/tools.ts) for `memory_write` and `memory_forget`): resolves verified provenance from `conversations` before planning any mutation and rejects unauthorized origins immediately.
  2. **Planner & Mind participant validator layer** ([`apps/core/src/modules/memory/typed.ts`](../../apps/core/src/modules/memory/typed.ts) and [`apps/core/src/modules/memory/store.ts`](../../apps/core/src/modules/memory/store.ts)): `memory`'s `participant.validate` rejects any `memory_facts` insert/update where `type IN ('user_profile', 'behavior')` and `provenance_origin !== 'owner'`.
  3. **Post-turn introspection layer** ([`apps/core/src/modules/pulse/introspection.ts`](../../apps/core/src/modules/pulse/introspection.ts)): introspection emits typed-memory proposals only. M3 emits `owner: ''` in `buildEvidenceTurns` and excludes non-owner inputs in `buildSettledRuns`. Any typed-memory proposals emitted by introspection for `user_profile` or `behavior` MUST include at least one verbatim `role: 'owner'` quote verified by `exactQuote` against an `origin: 'owner'` turn; `routine`, `backgroundTask`, `pulse`, and `internalFeedback` turns can never satisfy this check.
- **Evidence recording**: Every persisted fact writes at least one `memory_fact_evidence` row recording `(fact_id, conversation_id, request_id, provenance_origin, role, quote, start, end, attestation, created_at)`. When `memory_write` supplies `meta.quote` on an owner turn, Core validates it with `exactQuote` against the active turn; when omitted, Core still records durable turn provenance `(conversation_id, request_id, provenance_origin, role: origin === 'owner' ? 'owner' : 'wivyn', quote: '', start: 0, end: 0)` (or a scrubbed non-secret excerpt) so every fact has an auditable origin and rewind/forgetting hook.

### 7. Secret and sensitive PII guard

A deterministic, zero-dependency scanner ([`apps/core/src/modules/memory/secrets.ts`](../../apps/core/src/modules/memory/secrets.ts)) inspects **every field** on **all write paths** (`memory_write`, `memory.writeFact`, and introspection typed-memory proposals—covering `fact`, `meta.name`, `meta.aliases`, `meta.goal`, `meta.path`, and `meta.quote`) **before** constructing any `Op` or `Rejection`.

#### 7.1 Detected categories

| Tier | Category | Detection rules | Allowed non-sensitive counterparts (no false positives) |
| --- | --- | --- | --- |
| **Tier A (Hard secrets — always reject)** | `password` | Keyword + value (`password`, `passwd`, `pwd`, `passphrase`, `pin`, `密码`, `口令`, `验证码`, `recovery code` followed by assignment/value) or URL credentials (`scheme://user:pass@host`). | Mentioning *"uses 1Password"* without a credential value. |
| **Tier A** | `token` | Known secret prefixes (`sk-`, `sk-proj-`, `sk-ant-`, `ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `github_pat_`, `AKIA[0-9A-Z]{16}`, `AIza`, `xox[baprs]-`, `glpat-`, `npm_`, `pypi-`, `Bearer <tok>`), JWTs (`eyJ...\.eyJ...\.`), PEM private key headers (`-----BEGIN .* PRIVATE KEY-----`), and generic `api_key`/`access_token`/`secret`/`密钥`/`私钥` + high-entropy strings (`>= 16` chars). | Short identifiers (`ADR-0034`, `PR-155`, commit SHAs without secret keywords). |
| **Tier A** | `payment_card` | 13–19 digit sequences (allowing spaces or hyphens) that pass the **Luhn checksum**, plus CVV/CVC values near card context. | Timestamps, order/invoice numbers failing Luhn, dollar budgets (`$50,000`). |
| **Tier B (Contact & granular location PII — redact or reject)** | `email` | Standard `local@domain.tld` email addresses. | Handles without domain (`@alice`) when not an email. |
| **Tier B** | `phone` | International/regional phone formats (`+<cc>` + 7–14 digits, Chinese mobile `1[3-9]\d{9}`, North American `(xxx) xxx-xxxx` / `xxx-xxx-xxxx` with phone cues). | Dates (`2026-12-27`), version strings (`1.12.0`), ports (`127.0.0.1:8080`). |
| **Tier B** | `street_address` | Street number + thoroughfare suffix (`St`, `Street`, `Ave`, `Rd`, `Blvd`, `Ln`, `Dr`, `Way`, `Apt`, `Suite`, postal/ZIP codes) or Chinese granular street/building/unit/room patterns (`路\d+号`, `街\d+号`, `弄\d+号`, `小区`, `单元`, `\d+室`). | **City, region, country, office city, and timezone** (`Shanghai`, `San Francisco`, `Asia/Shanghai`) are explicitly **allowed**. |

#### 7.2 Enforcement policy and zero-leakage guarantee

- **Tier A match anywhere in `fact` or `meta`**: **Reject unconditionally.** Write nothing to `memory.sqlite`. Return `{ changesetId: null, action: 'blocked_secret', categories, message: 'Not stored in memory (saved elsewhere). Credentials, tokens, passwords, and payment cards must never be saved in memory.' }`.
- **Tier B match in `meta.name` / `meta.aliases` / `meta.path`**: **Reject** (entity/workstream names and paths must never contain emails, phone numbers, or street addresses), returning `action: 'blocked_secret'` with `"saved elsewhere"`.
- **Tier B match in `fact`**:
  - Replace each matched PII span with `"saved elsewhere"` (and scrub `meta.quote` identically so raw PII never enters `memory_fact_evidence`).
  - If the scrubbed `fact` has no substantive remaining statement (e.g. `"Owner's phone number is saved elsewhere"` / `< 4` non-boilerplate tokens remaining after removing contact-label words and `"saved elsewhere"`), **reject** with `action: 'blocked_secret'` and `message: 'Not stored in memory (saved elsewhere). Addresses, phone numbers, and email addresses are not persisted in memory.'`.
  - Otherwise, persist the scrubbed fact (e.g. `"Alice Chen is VP of Engineering at Acme Corp (contact saved elsewhere)."`), set `redacted: true` in the tool response, and include `message: 'Stored with sensitive contact details replaced as "saved elsewhere".'`.
- **Zero raw-secret leakage into `pulse.sqlite` and no redacted-trigger placeholders**: Secret/PII rejections **must never** write raw `fact` or `meta` payloads into `pulse.sqlite`'s `changesets.rejected` column or stderr logs. Audit entries record only the detected category list (`['token']`) and redacted reason (`secret_or_pii_blocked`), never the matched substring. Legacy `triggers` and redacted-trigger placeholders are deleted along with the legacy graph.

### 8. Direct refactor and legacy removal (no compatibility, no migration)

Per the explicit owner decision ("别做兼容，而是去重构"), M5 performs a clean, complete cutover to typed memory with **zero legacy compatibility bridges and zero data migration**:

1. **Delete legacy graph memory paths**:
   - Remove legacy `nodes`, `edges`, `triggers`, `evidence`, `cue_embeddings`, `nodes_fts`, and `nodes_bi` tables, indexes, and triggers from `memory.sqlite`.
   - Delete legacy graph activation (`memory/activation.ts`, `memory/activation-csr.ts`), encoding (`memory/encoding.ts`), embeddings (`memory/embeddings.ts`, `pulse/embeddings.ts`), graph node views/search/consolidation paths, materialized legacy revisions, and redacted-trigger placeholders.
   - Delete `legacy_ref` columns/tables/indexes and migration helpers (`memory/typed-migrate.ts`, `memory/typed-migrate-helpers.ts`).
2. **Delete legacy `standing_orders` completely**:
   - Remove the `standing_orders` table from `automations.sqlite`, the `standing_order_set` tool, the `automations.standingOrders` / `upsertStandingOrder` / `deleteStandingOrder` RPCs, all `onStandingOrderChanged` sync bridges, and the `standing_orders` prompt section/fallback.
   - All durable owner behavioral rules live exclusively in `behavior/rules` in `memory.sqlite`.
3. **Delete legacy `self` / introspection-evidence memory paths**:
   - Remove legacy introspection-evidence graph encoding, legacy `memory_remember` / `memory_revise` tools, legacy `self` memory bridges, and `memory/typed-sleep-legacy.ts`.
   - `self.sqlite` retains only Wivyn's own learned self-model (`soul` / `owner_state`), with zero legacy graph-node evidence coupling or duplication into `memory_facts`.
4. **Exclusive typed-memory callers**:
   - Prompt assembly (`section('typed_memory')`), tools (`memory_write`, `memory_forget`, `memory_recall`), pulse introspection, sleep consolidation, routines, rewind/compensation, and `packages/protocol` all operate exclusively on `memory_records`, `memory_facts`, `memory_fact_evidence`, `memory_record_evidence`, and `tombstones`.
5. **No data migration**:
   - Pre-M5 legacy graph rows and `standing_orders` rows are not migrated or backfilled into typed memory; there is no `'migration'` provenance origin or `'migrated'` fact source.

### 9. Simplified sleep consolidation

Sleep consolidation (`memory.consolidateTyped(...)`, committed inside Pulse's `sleep_consolidate` changeset so [`pulse.revertSleep`](../../apps/core/src/modules/pulse/sleep.ts) rolls it back atomically) is **strictly deterministic and minimal**. It performs **ONLY** two operations on typed facts:

1. **Deduplicate exact and near-duplicate active facts**:
   - Within each `record_path`, detect exact duplicates (`normalized_fact` match) and value/negation-guarded near-duplicates (using the same deterministic critical-value and negation-polarity guards from Section 3.2).
   - Keep one existing verbatim fact row intact (preferring `'owner'` provenance, then higher confidence / richer wording), carry forward `memory_fact_evidence` rows from the duplicate(s), and mark redundant duplicate rows `status = 'superseded'`, `valid_until = now`, `superseded_by = keptId`.
   - Never alter the kept fact's sentence text and never downgrade `provenance_origin`.
2. **Expire facts past `valid_until`**:
   - For any `status = 'active'` fact whose `valid_until IS NOT NULL AND valid_until <= now`, transition it to `status = 'forgotten'`, `forgotten_at = now`, `forget_reason = 'sleep_expired'`.

**Explicit prohibitions — sleep consolidation NEVER**:

- **NEVER rewrites, edits, or paraphrases** fact sentences.
- **NEVER merges** distinct facts into a newly synthesized sentence (no LLM semantic-merge or summary-generation pass).
- **NEVER promotes** conversation quotes, episodes, or legacy records into behavioral rules or profile facts (`typed-sleep-legacy.ts` is deleted).
- **NEVER invents** new `user_profile` or `behavior` facts or mutates `provenance_origin`.

Because sleep consolidation makes zero LLM calls and performs only deterministic deduplication and `valid_until` expiration, it preserves verbatim fact fidelity, respects all provenance and secret invariants, and reverts cleanly on `pulse.revertSleep`.

### 10. Test plan

1. **Schema, journal replay, ADR-0024 projection, rewind/compensation, and rollback**:
   - `memory.sqlite` initializes cleanly with typed-memory tables (`memory_records`, `memory_facts`, `memory_fact_evidence`, `memory_record_evidence`, `tombstones`) and derived FTS/bigram indexes, with no legacy graph tables or `legacy_ref`.
   - Crash between `pulse.sqlite` journal append and `memory.sqlite` apply converges cleanly on startup replay with FTS/bigram indexes in sync.
   - `pulse.revert`, `pulse.revertSleep`, `pulse.forget`, and `rewind` (`remember` and `erase` modes) properly compensate or tombstone typed records, facts, and evidence without legacy node paths or materialized legacy revisions.
2. **Typed taxonomy, record resolution, and write-time deduplication**:
   - Writes succeed for all four types (`world` with `person`/`place`/`organization`, `user_profile`, `behavior`, `workstream`); unknown types and multi-sentence dumps are rejected.
   - `world` / `workstream` writes resolve existing records by `path`, normalized `name`, and unambiguous `alias`, merging new aliases without creating duplicate records; ambiguous aliases do not silently collapse distinct entities.
   - Exact duplicate (case/whitespace/punctuation variants) creates zero new rows and merges evidence.
   - Near-duplicate with matching critical values merges cleanly; differing numbers, dates, versions, or negation polarity are **never** silently merged.
3. **Temporal correction (`valid_from` / `valid_until`)**:
   - `memory_forget` marks fact `forgotten` with `valid_until = now` while preserving historical row; `not_found` and `ambiguous` return explicit non-destructive results.
   - Correction (`memory_forget` + `memory_write`) hides old fact from default recall/prompt injection while returning both old (`validFrom..validUntil`) and new (`validFrom..null`) when `includeHistorical: true`.
4. **Recall ranking, substring fallback, filters, and open-by-path**:
   - Distinctive-word (IDF) overlap scoring outranks high-frequency common-word overlap and incorporates `record_path`, `name`, and `aliases`.
   - Case-insensitive substring fallback matches short tokens (`Q4`, `UI`, `Go`), abbreviations (`CTO`, `K8s`), and IDs (`PR-155`, `ADR-0034`); CJK queries match via `memory_facts_bi` and substring fallback.
   - Filters (`type`, `within` exact/prefix, `after`, `before`, `limit`, `includeHistorical`) and single-record `path` open return dated, typed facts.
   - Child subagent `memory_recall` excludes `user_profile`.
5. **Always-on system prompt injection and budgets**:
   - `section('typed_memory')` injects `behavior` + `user_profile` facts and a bounded path-only index of `world` and `workstream` (asserting no `world`/`workstream` fact bodies leak into the system prompt).
   - Exceeding `TYPED_MEMORY_TOKEN_BUDGET` preserves `behavior` and `user_profile` priority and emits an explicit truncation count for overflowing index entries.
   - Immediate reflection after `memory_write` and immediate removal after `memory_forget`; no `standing_orders` fallback and no legacy graph `<inner>` activation.
6. **M3 provenance write gate**:
   - `owner` turns and owner RPCs can write/forget all four types.
   - `routine`, `backgroundTask`, and `pulse` turns are rejected on `user_profile` and `behavior` writes/forgets, and allowed on `world` and `workstream` with their true non-owner `provenance_origin`.
   - `internalFeedback` (`onYield` continuation) and child subagents (`delegation`) are rejected on all typed memory mutations.
   - Introspection cannot emit `user_profile` / `behavior` facts from non-owner turns.
7. **Secret and PII guard**:
   - Passwords, API tokens (`sk-...`, `ghp_...`, `AKIA...`, JWT, PEM private key), and Luhn-valid payment cards are rejected with `"saved elsewhere"`, and zero raw secret bytes appear in `memory.sqlite` or `pulse.sqlite` (`changesets.rejected`).
   - Emails, phone numbers, and granular street addresses are rejected (when pure PII) or scrubbed to `"saved elsewhere"` in both `fact` and `memory_fact_evidence.quote`.
   - City, country, timezone, dates, version numbers, dollar budgets, and non-Luhn IDs pass without false positives.
   - No redacted-trigger placeholders exist anywhere in storage or journal ops.
8. **Legacy removal and exclusive typed-memory cutover**:
   - Legacy `standing_orders`, `standing_order_set`, `memory_remember`, `memory_revise`, legacy graph tables (`nodes`, `edges`, `triggers`, `evidence`, `cue_embeddings`), `legacy_ref`, `typed-sleep-legacy`, and sync/migration bridges are absent; every caller (prompt assembly, tools, pulse, sleep, routines, rewind/compensation, protocol) operates exclusively on typed memory.
9. **Simplified sleep consolidation**:
   - Sleep deduplicates exact/near-duplicate active facts (preserving verbatim kept sentence and provenance) and expires facts past `valid_until`.
   - Sleep NEVER rewrites, merges, or paraphrases sentences and NEVER promotes quotes into rules.
   - `pulse.revertSleep` rolls back sleep deduplication and expiration cleanly.
10. **Protocol, Swift, and docs parity**:
    - `packages/protocol` exposes typed memory only; `Protocol.generated.swift` is regenerated cleanly; `pnpm typecheck`, `pnpm test`, `pnpm build`, and `pnpm run docs` all pass.

### 11. Out of scope and deferred items

- **Approval flows, permission layers, or capability ceilings**: Explicitly prohibited by [ADR-0014](0014-v2-architecture.md) and [`AGENTS.md`](../../AGENTS.md).
- **macOS UI work beyond generated protocol**: No macOS UI views or Swift frontend changes in this milestone—only regenerating `Protocol.generated.swift` from the updated `packages/protocol` contracts.
- **Vector embedding pipeline for typed facts**: Out of scope; legacy `cue_embeddings` is deleted and recall uses distinctive-word overlap plus case-insensitive substring fallback.
- **Legacy data migration or backwards-compatibility bridges**: Explicitly dropped per owner decision.

## Consequences

- **Single source of truth for personal-agent memory**: Entities (`world`), owner profile (`user_profile`), behavioral rules (`behavior`), and long-running initiatives (`workstream`) live in one clean, deduplicated, bitemporal typed schema in `memory.sqlite`, eliminating dual-store sync bugs between `memory.sqlite`, `automations.sqlite`, and `self.sqlite`.
- **Simpler, smaller Core and protocol surface**: Deleting legacy graph activation/encoding/embeddings, `standing_orders`, `memory_remember`/`memory_revise`, `legacy_ref`, migration backfills, materialized legacy revisions, redacted-trigger placeholders, and `typed-sleep-legacy` removes an entire parallel architecture and its maintenance burden.
- **Bounded, cache-friendly prompt footprint**: Every turn carries durable behavioral rules and owner context plus a compact path index of entities and workstreams under a hard token ceiling, fetching full record bodies only when needed via `memory_recall`.
- **Verifiable provenance, secret safety, and verbatim fidelity**: M3 provenance gates prevent non-owner inputs from poisoning `user_profile` or `behavior`, deterministic secret/PII scanning blocks raw credentials and personal contact details across all write paths, and deterministic deduplicate-and-expire sleep consolidation guarantees facts are never silently paraphrased or promoted from quotes into rules.
- **Known limitations and trade-offs**:
  - Clean cutover means pre-M5 legacy graph nodes and `standing_orders` rows are not migrated automatically.
  - Regex/heuristic secret and street-address detection cannot achieve 100% recall on obfuscated secrets or arbitrary international address formats; conservative patterns favor zero false positives on cities/dates/IDs while catching standard credentials, Luhn cards, emails, phone numbers, and common English/Chinese street formats.
  - Because sleep consolidation never calls an LLM to rewrite or paraphrase sentences and write-time/sleep near-duplicate matching stays conservative when numbers, dates, or negation polarity differ, semantically equivalent facts with completely disjoint vocabulary remain separate until explicitly consolidated by the owner or model via `memory_forget` + `memory_write`.
