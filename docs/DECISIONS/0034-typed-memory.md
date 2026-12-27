# ADR-0034: Add journaled typed memory with write-time deduplication, provenance gating, and secret guards

> **Accepted** Introduce a fixed four-type memory model (`world`, `user_profile`, `behavior`, `workstream`) inside `memory.sqlite` committed through the Pulse mind journal, with write-time deduplication, bitemporal fact history, distinctive-term recall with substring fallback, bounded always-on prompt injection, M3 provenance write gates, and deterministic secret/PII blocking.

## Context

Wivyn already has a durable mind substrate across four Core-owned SQLite databases coordinated by a single Pulse changeset journal ([ADR-0022](0022-mind.md), [ADR-0024](0024-journal-row-projection.md), [`docs/architecture/mind.md`](../architecture/mind.md)), plus durable five-kind input provenance from Milestone M3 ([ADR-0032](0032-feedback-provenance.md)) and event-driven routines from Milestone M4 ([ADR-0033](0033-routines.md)). However, persistent personal-agent memory currently falls short of Grok Bot–grade recall and behavioral reliability in seven concrete ways:

1. **Missing entity and workstream structure**: [`memory/store.ts`](../../apps/core/src/modules/memory/store.ts#L9-L26) stores untyped graph nodes (`episode`, `concept`, `belief`, `procedure`) with UUID keys. There is no first-class record per person/place/organization (canonical name, kind, aliases, owner relationship, inter-entity links) and no per-workstream container for long-running goals, dated decisions/plan changes with reasons, exact-value outcomes, and workstream-local rules.
2. **Fragmented owner profile and behavioral rules**: Durable facts about the owner and rules for how Wivyn should behave are split across three disconnected stores—`nodes` in [`memory/store.ts`](../../apps/core/src/modules/memory/store.ts#L9-L19), `dispositions` / `relationship` / ephemeral `owner_state` (6-hour TTL) in [`self/schema.ts`](../../apps/core/src/modules/self/schema.ts#L12-L56) and [`self/store.ts`](../../apps/core/src/modules/self/store.ts#L125-L137), and `standing_orders` in [`automations/schema.ts`](../../apps/core/src/modules/automations/schema.ts#L86-L95) (stored in `automations.sqlite` outside the Mind journal).
3. **No write-time deduplication**: [`memory/encoding.ts`](../../apps/core/src/modules/memory/encoding.ts#L57) assigns a fresh `randomUUID()` on every `add` proposal and never checks existing active records for exact or near duplicates. Consolidation only runs later during sleep ([`pulse/consolidation.ts`](../../apps/core/src/modules/pulse/consolidation.ts#L28-L130)).
4. **Heavyweight, ID-bound temporal revisions**: [`memory/encoding.ts`](../../apps/core/src/modules/memory/encoding.ts#L109-L191) and [`memory/views.ts`](../../apps/core/src/modules/memory/views.ts#L214-L259) already have `valid_from` / `valid_until` columns on `nodes`, but revising a fact requires knowing an opaque UUID `target` and supplying an exact verbatim quote ([`pulse/tools.ts`](../../apps/core/src/modules/pulse/tools.ts#L16-L35)). There is no ergonomic `memory_write` / `memory_forget` lifecycle where temporal correction is simply forgetting the old fact (setting `valid_until`) and writing the new one.
5. **No always-on typed prompt view or compact index**: [`pulse/input.ts`](../../apps/core/src/modules/pulse/input.ts#L30-L324) injects dynamic spreading-activation nodes into per-turn `<inner>` blocks (capped at `INNER_TOKEN_BUDGET = 1200`, only on owner submissions via [`conversations/submit.ts`](../../apps/core/src/modules/conversations/submit.ts#L135-L158) and [`conversations/submit.ts`](../../apps/core/src/modules/conversations/submit.ts#L258)), while [`automations/index.ts`](../../apps/core/src/modules/automations/index.ts#L287) renders `standing_orders` independently up to `MAX_STANDING_ORDERS_PROMPT_CHARS = 4000` ([`automations/store-helpers.ts`](../../apps/core/src/modules/automations/store-helpers.ts#L404-L466)). Every turn needs bounded `user_profile` + `behavior` facts and a compact path-only index of `world` and `workstream` records, with full bodies fetched on demand.
6. **Incomplete provenance write gates on memory and standing-order tools**: [`pulse/tools.ts`](../../apps/core/src/modules/pulse/tools.ts#L40-L41) checks `active?.rootRequestId && !active.childConversationId` without explicitly inspecting M3's `active.origin` or detecting `internalFeedback` (`onYield`) continuations, and [`automations/tools.ts`](../../apps/core/src/modules/automations/tools.ts#L357-L378) exposes `standing_order_set` with no provenance check at all—allowing a routine or background-report turn to mutate owner behavioral rules.
7. **Prose-only secret guidance**: [`pulse/prompts.ts`](../../apps/core/src/modules/pulse/prompts.ts#L50) asks the model not to store credentials, but Core has no deterministic guard blocking or redacting street addresses, phone numbers, email addresses, payment cards, API tokens, or passwords—and rejected proposals in [`pulse/tools.ts`](../../apps/core/src/modules/pulse/tools.ts#L94-L101) can currently log raw rejected text into `pulse.sqlite`'s `changesets.rejected` column.

## Decision

Milestone M5 introduces **typed memory** as a first-class, journaled layer inside the existing `memory` Mind module (`memory.sqlite`), coordinated through Pulse's single changeset journal ([ADR-0022](0022-mind.md)), gated by M3 input provenance ([ADR-0032](0032-feedback-provenance.md)), and protected by a deterministic secret/PII guard.

Core invariants remain intact: plain industry naming, fixed built-in modules with no plugin manager ([`docs/architecture/extensions.md`](../architecture/extensions.md)), no approval flows or permission ceilings ([ADR-0014](0014-v2-architecture.md)), Core-exclusive SQLite ownership ([ADR-0019](0019-native-core.md)), four Mind stores under one journal ([ADR-0022](0022-mind.md)), and additive-only protocol extensions so unmodified macOS Swift views continue to build cleanly.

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
  - `user_profile` always resolves to `user_profile/owner`; `behavior` always resolves to `behavior/rules`. Both singleton rows are lazily created on first write (or migration) inside the same changeset.
  - `world` resolves in strict order: (1) exact `meta.path` if provided (validating `entity_kind` match if also given); (2) active `world` record of the same `meta.kind` whose normalized `name` equals `normalizeName(meta.name)`; (3) unambiguous single active `world` record of the same `meta.kind` whose normalized `aliases` contains `normalizeName(meta.name)` (if multiple records share an alias, do not merge—create or require disambiguation via `meta.path` or full `meta.name`); (4) otherwise create `world/<kind>/<slug>`.
  - `workstream` resolves in the same order across `workstream` records (exact `meta.path` -> exact normalized `name` -> unambiguous normalized `alias` -> create `workstream/<slug>`).
  - When a write resolves an existing `world` or `workstream` record and supplies new `meta.aliases`, `meta.goal`, or `meta.lifecycleStatus`, update `memory_records` in the same changeset (unioning normalized unique aliases, capped at 32 per record).

**Relationship to existing episodic graph (`nodes`)**:

- Existing `episode` nodes in [`memory/store.ts`](../../apps/core/src/modules/memory/store.ts#L9-L19) remain the autobiographical substrate for `pulse` introspection, `emotion` resonance, `self` stances/dispositions/autobiography, and sleep review. Episodes are *not* forced into the four typed categories. Typed memory is the authoritative structured store for entities, owner profile, behavioral rules, and workstreams.

### 2. Storage location, SQL schema, and Mind journal consistency

Typed memory lives inside **`memory.sqlite`** ([`apps/core/src/modules/memory/store.ts`](../../apps/core/src/modules/memory/store.ts#L151-L161)), owned exclusively by the `memory` module. Keeping typed memory inside `memory.sqlite` rather than creating a fifth Mind store preserves the four-store topology of [ADR-0022](0022-mind.md) (`MindModule = 'memory' | 'emotion' | 'self' | 'pulse'`, [`packages/protocol/src/modules/mind.ts`](../../packages/protocol/src/modules/mind.ts#L17)) and allows atomic SQLite transactions across typed records, facts, evidence, and derived lexical indexes.

#### 2.1 Authoritative SQL schema (`memory.sqlite` Migration 9)

`openMemoryStore` ([`apps/core/src/modules/memory/store.ts`](../../apps/core/src/modules/memory/store.ts#L152-L161)) currently runs 8 migrations (`PRAGMA user_version = 8`). M5 appends Migration 9 to `openMindStore`:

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
    CHECK(provenance_origin IN ('owner','backgroundTask','routine','pulse','internalFeedback','migration','sleep')),
  source TEXT NOT NULL
    CHECK(source IN ('told','observed','inferred','reflected','migrated')),
  confidence REAL NOT NULL CHECK(confidence BETWEEN 0 AND 1),
  scope TEXT,
  legacy_ref TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  forgotten_at INTEGER,
  forget_reason TEXT
);

CREATE INDEX memory_facts_record_status
  ON memory_facts(record_path, status, valid_from DESC, id);
CREATE INDEX memory_facts_type_status
  ON memory_facts(type, status, valid_from DESC, id);
CREATE INDEX memory_facts_dedup
  ON memory_facts(record_path, status, normalized_fact);
CREATE UNIQUE INDEX memory_facts_legacy_ref
  ON memory_facts(legacy_ref) WHERE legacy_ref IS NOT NULL;

CREATE TABLE memory_fact_evidence (
  fact_id TEXT NOT NULL REFERENCES memory_facts(id),
  conversation_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  provenance_origin TEXT NOT NULL
    CHECK(provenance_origin IN ('owner','backgroundTask','routine','pulse','internalFeedback','migration','sleep')),
  role TEXT NOT NULL CHECK(role IN ('owner','wivyn','system')),
  quote TEXT NOT NULL,
  start INTEGER NOT NULL DEFAULT 0,
  end INTEGER NOT NULL DEFAULT 0 CHECK(end >= start),
  created_at INTEGER NOT NULL,
  PRIMARY KEY(fact_id, conversation_id, request_id, role, start)
);

CREATE INDEX memory_fact_evidence_turn
  ON memory_fact_evidence(conversation_id, request_id);
```

#### 2.2 Derived search indexes (non-journaled, rebuildable)

Also created in Migration 9 (and maintained synchronously by SQLite triggers inside `rowParticipant` apply transactions, matching `nodes_fts` / `nodes_bi` in [`memory/store.ts`](../../apps/core/src/modules/memory/store.ts#L240-L258)):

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

- Triggers on `memory_facts` (`AFTER INSERT`, `AFTER UPDATE`, `AFTER DELETE`) join `memory_records` on `record_path` to populate `memory_facts_fts` (with `rowid = memory_facts.rowid`) and `memory_facts_bi` (via the existing deterministic SQL function `cjk_bigrams`, [`memory/store.ts`](../../apps/core/src/modules/memory/store.ts#L240)).
- An `AFTER UPDATE OF name, aliases ON memory_records` trigger refreshes the `memory_facts_fts` / `memory_facts_bi` entries for all facts belonging to that `record_path` so newly added aliases are immediately searchable.
- These virtual tables are derived indexes only: they are never logged as journal `Op`s and can be rebuilt from `memory_records` + `memory_facts`.
- Existing `cue_embeddings` ([`memory/embeddings.ts`](../../apps/core/src/modules/memory/embeddings.ts#L40-L116)) remains untouched for graph `nodes`; M5 introduces no new embedding pipeline.

#### 2.3 Mind journal, Merkle digests, and ADR-0024 compliance

- **Participant table registration**: Add `memory_records`, `memory_facts`, and `memory_fact_evidence` to `memoryTables` in [`apps/core/src/modules/memory/store.ts`](../../apps/core/src/modules/memory/store.ts#L32-L45). Every typed-memory mutation produces `Op` records through `memoryOp(...)` and commits through Pulse's `MindLog.commit(...)` ([`apps/core/src/modules/pulse/log.ts`](../../apps/core/src/modules/pulse/log.ts#L240-L274)).
- **Crash recovery and replay**: Because `changesets` in `pulse.sqlite` is the single commit point ([ADR-0022](0022-mind.md)), any crash between journal append and `memory.sqlite` apply converges deterministically on startup replay via `rowParticipant` ([`apps/core/src/runtime/mind-rows.ts`](../../apps/core/src/runtime/mind-rows.ts#L178-L240)).
- **Schema evolution ([ADR-0024](0024-journal-row-projection.md))**: New proposals are validated against the full column set in `rowParticipant.validate` ([`mind-rows.ts`](../../apps/core/src/runtime/mind-rows.ts#L194-L226)), while historical committed rows project surviving columns with `NULL` for future appended nullable columns.
- **Tamper-digest compatibility**: `rowMerkle` ([`apps/core/src/runtime/mind-merkle.ts`](../../apps/core/src/runtime/mind-merkle.ts#L65-L74)) embeds a `merkle-v4:<sha256(tableSchema)>:` scope prefix into the stored digest. Adding the three tables to `memoryTables` changes this prefix, so `mind-rows.ts` ([`mind-rows.ts`](../../apps/core/src/runtime/mind-rows.ts#L54-L55)) treats pre-M5 `applied.digest` rows as a schema upgrade rather than raising a false `tamper` event.
- **Changeset visibility and closed Swift enums**:
  - Register `memory_records` (`['path', 'type', 'name', 'entity_kind', 'lifecycle_status', 'goal', 'summary']`), `memory_facts` (`['record_path', 'type', 'fact', 'fact_date', 'status', 'provenance_origin', 'source', 'forget_reason']`), and `memory_fact_evidence` (`['fact_id', 'conversation_id', 'request_id', 'provenance_origin', 'role', 'quote']`) in `visibleFields` in [`apps/core/src/modules/pulse/views.ts`](../../apps/core/src/modules/pulse/views.ts#L48-L67).
  - Reuse existing `ChangesetKindSchema` literals ([`packages/protocol/src/modules/mind.ts`](../../packages/protocol/src/modules/mind.ts#L10-L16)) so exhaustive Swift switches in [`apps/macos/Wivyn/MindWords.swift`](../../apps/macos/Wivyn/MindWords.swift#L265-L297) continue to compile with zero macOS edits:
    - `memory_write` tool -> `origin: 'tool'`, `kind: 'memory_remember'`, `summary: "memory_write <taskId>:<callId>"`
    - `memory_forget` tool -> `origin: 'tool'`, `kind: 'memory_revise'` (temporal invalidation), `summary: "memory_forget <taskId>:<callId>"`
    - Owner RPCs (`memory.writeFact` / `memory.forgetFact`) -> `origin: 'owner'`, `kind: 'owner_revise'`
    - Hard evidence erasure (`pulse.forget` / `rewind` erase) -> `origin: 'owner' | 'rewind'`, `kind: 'forget'`
    - Introspection / sleep -> `kind: 'introspect'` / `kind: 'sleep_consolidate'`
    - Startup migration backfill -> `origin: 'owner'`, `kind: 'owner_revise'`, `summary: 'Migrated legacy memory to typed records'` (idempotent via `legacy_ref`).

### 3. Self-contained facts, write-time deduplication, and temporal correction

#### 3.1 Fact shape and normalization

Every persisted `fact` must be a **self-contained single sentence** that remains intelligible without surrounding chat context (e.g. `"Alice Chen is VP of Engineering at Acme Corp and reports to the CEO."` rather than `"She is VP there."`).

Validation and normalization rules (`apps/core/src/modules/memory/typed-normalize.ts`):

1. Trim leading/trailing whitespace; collapse internal newlines, tabs, and repeated whitespace to a single ASCII space.
2. Require `1 <= fact.length <= 1000`. Reject bullet lists (`\n- `, `\n* `, numbered multi-item lists) and multi-sentence dumps (more than 2 terminal sentence boundaries outside abbreviations, decimals, version numbers, URLs, or dates) with `fact_must_be_single_sentence`.
3. `normalizeFact(fact)`:
   - Apply Unicode `NFKC` and `toLocaleLowerCase('en')`.
   - Normalize curly quotes/dashes to ASCII equivalents, strip leading/trailing terminal punctuation (`.`, `。`, `!`, `！`, `;`, `；`), strip redundant internal punctuation except characters significant inside values/IDs (`.`, `-`, `_`, `/`, `#`, `%`, `$`, `€`, `¥`, `:`), and collapse whitespace.
4. `extractCanonicalTokens(fact)`:
   - Extract Unicode alphanumeric/identifier tokens (`[\p{L}\p{N}]+(?:[._:/#-][\p{L}\p{N}]+)*`), lowercased, removing a small English stopword set (`the`, `a`, `an`, `is`, `are`, `was`, `were`, `be`, `of`, `to`, `in`, `on`, `for`, `with`, `at`, `by`, `as`, `that`, `this`) for similarity scoring (never removed from `normalized_fact`).
   - Extract CJK bigrams via [`bigrams()`](../../apps/core/src/modules/memory/lexical.ts#L14-L43) plus standalone single CJK characters where a CJK run has length 1.
   - Persist the sorted unique token list in `tokens_json` for fast write-time near-dedup and recall scoring.

#### 3.2 Write-time deduplication within a record

On every `memory_write` (and introspection/migration write), Core compares the incoming fact against all **`status = 'active'`** facts sharing the resolved `record_path`:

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
   - **Critical value & polarity guard** (prevents silently swallowing temporal changes or exact-value updates!):
     - Extract critical value tokens (numbers, percentages, currency amounts, dates `YYYY-MM-DD`, semver strings, issue/PR/ADR IDs) and negation markers (`not`, `no`, `never`, `don't`, `doesn't`, `won't`, `cannot`, `stopped`, `left`, `former`, `不`, `没`, `没有`, `不要`, `不再`, `已离职`, `停止`).
     - If `criticalValues(existing) !== criticalValues(incoming)` or `negationPolarity(existing) !== negationPolarity(incoming)`: **do NOT treat as a near-duplicate!**
       - For `workstream` dated decisions/outcomes, distinct dates or values naturally coexist as separate facts (or if identical non-value stem with conflicting value, return a non-destructive `conflictHint: { existingFactId, existingFact, factDate }` alongside the result so the model can explicitly call `memory_forget` + `memory_write`).
   - When critical values and negation polarity **match** AND `(J >= 0.82 || (C >= 0.90 && min(|A|, |B|) >= 4) || (min(|A|, |B|) < 5 && D >= 0.85))`:
     - **Case 2a (equivalent wording, no strictly new detail)**: Keep `existing` active, attach new `memory_fact_evidence`, update `updated_at`, and return `{ action: 'dedup_near_merged', recordPath, factId: existing.id }`.
     - **Case 2b (incoming strictly refines existing: `C >= 0.90`, `|incoming| > |existing|`, and provenance permits modifying `existing`—e.g. non-owner cannot supersede an `owner` fact)**: Insert the richer `incoming` fact, transition `existing` to `status = 'superseded'`, `valid_until = now`, `superseded_by = newId`, carry forward `existing`'s `memory_fact_evidence` rows onto `newId`, and return `{ action: 'dedup_near_refined', recordPath, factId: newId, supersededFactId: existing.id }`.

#### 3.3 Temporal correction vs hard evidence erasure

Typed memory **never silently overwrites** a fact's text in place:

- **Temporal correction (`memory_forget` + `memory_write`)**:
  - `memory_forget` transitions the matched active fact to `status = 'forgotten'`, sets `valid_until = now`, `forgotten_at = now`, `forget_reason = meta?.reason ?? 'explicit_forget'`, and keeps the row in `memory_facts`.
  - The caller then writes the updated truth via `memory_write`, creating a new active fact with `valid_from = now`, `valid_until = NULL`.
  - Active recall and prompt injection exclude `forgotten` and `superseded` facts, while historical queries (`includeHistorical: true` or `before`) reveal exactly **what used to be true and until when** (`validFrom`..`validUntil`).
- **Hard privacy/rewind erasure (`pulse.forget` / `rewind` erase mode)**:
  - Distinct from temporal correction: when the owner invokes `memory.forget` or rewinds turns with `mode: 'erase'` ([`pulse/forget.ts`](../../apps/core/src/modules/pulse/forget.ts#L96-L150), [`pulse/rewind.ts`](../../apps/core/src/modules/pulse/rewind.ts#L75-L110)), `memory.forgetting(target, now)` ([`memory/forgetting.ts`](../../apps/core/src/modules/memory/forgetting.ts#L6-L56)) also queries `memory_fact_evidence` for the tombstoned turns, deletes those `memory_fact_evidence` rows, detaches any `superseded_by` references, and deletes any `memory_facts` row whose sole supporting evidence was the tombstoned turns (and logs the same `tombstones` barrier so future introspection cannot reintroduce them).
  - For `rewind` with `mode: 'remember'` ([`memory/consolidation.ts`](../../apps/core/src/modules/memory/consolidation.ts#L103-L125)), typed facts backed solely by rewound turns reduce `confidence = confidence * 0.7` rather than being deleted.

### 4. Tools, recall ranking, and additive protocol contracts

#### 4.1 Model tools

`memory_write` and `memory_forget` live in [`apps/core/src/modules/pulse/tools.ts`](../../apps/core/src/modules/pulse/tools.ts#L6-L122) (root-only via `pulse.rootOnly = true`, [`pulse/index.ts`](../../apps/core/src/modules/pulse/index.ts#L79), committing through `MindLog.commit(...)` with `changesets_tool_key` idempotency on `<toolName> <taskId>:<callId>`). `memory_recall` and `session_search` remain on the `memory` module ([`apps/core/src/modules/memory/index.ts`](../../apps/core/src/modules/memory/index.ts#L86-L160)).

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

3. **`memory_recall`** (upgraded in place in [`apps/core/src/modules/memory/index.ts`](../../apps/core/src/modules/memory/index.ts#L86-L122), `replay: 'safe'`, `effect: 'none'`):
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
     // Legacy optional filters preserved for backwards compatibility:
     kinds?: ('episode' | 'concept' | 'belief' | 'procedure')[],
     scope?: string,
   }
   ```
   - **Open-by-path mode**: When `path` is provided (with or without `query`), opens that `memory_records` row directly, returning record metadata (`path`, `type`, `name`, `entityKind`, `aliases`, `goal`, `lifecycleStatus`, `summary`, `updatedAt`) and its matching facts (filtered by `query`, `after`, `before`, `includeHistorical`, `limit`). Every fact carries `date` (`fact_date`), `type`, `recordPath`, `fact`, `status`, `validFrom`, `validUntil`, and `provenanceOrigin`.
   - **Query retrieval and distinctive shared-term ranking**:
     1. Parse query into distinct word tokens, CJK bigrams, and raw identifier/abbreviation tokens (`len < 3`, uppercase abbreviations like `CTO`/`NYC`/`Q4`/`UI`, or tokens with digits/punctuation like `PR-155`, `ADR-0034`, `v1.12.0`).
     2. Gather candidates from `memory_facts_fts` (covering `record_path`, `record_name`, `record_aliases`, `fact`) and `memory_facts_bi` (CJK bigrams).
     3. **Case-insensitive substring fallback**: Whenever any query token is short (`< 3` code points), contains digits/hyphens/slashes/underscores, or FTS returns fewer than `limit` candidates, also scan eligible rows with case-insensitive substring matching (`instr(lower(haystack), lower(term)) > 0`) over `record_path || ' ' || record_name || ' ' || record_aliases || ' ' || fact`. This guarantees reliable retrieval of IDs, short codes, and abbreviations that FTS tokenizers or trigram indexes miss.
     4. **Distinctive shared-term (IDF) scoring**: For each matched query term `t`, look up document frequency `df(t)` across active facts (from `memory_facts_fts_vocab` / `memory_facts_bi_vocab` or candidate-set fallback for substring-only terms) over corpus size `N`, and compute `idf(t) = ln(1 + (N - df(t) + 0.5) / (df(t) + 0.5))`. Rank each candidate by:
        `score = sum_{t in query ∩ factTokens} idf(t) + 1.25 * sum_{t in query ∩ recordMetaTokens} idf(t) + substringBonus`
        where `recordMetaTokens` combines tokens from `record_path`, `record_name`, and `record_aliases` (so naming the entity or workstream boosts its facts), and `substringBonus` rewards exact case-insensitive ID/abbreviation matches (`+1.5` per matched raw ID/short term). Break ties deterministically by matched distinctive term count DESC, `valid_from` DESC, `record_path` ASC, `id` ASC.
     5. Apply filters (`type`, `within` matching `record_path = within OR record_path LIKE within || '/%'`, `after`, `before`, `includeHistorical`, `limit`).
     6. **Child subagent scoping**: Matching [`memory/index.ts`](../../apps/core/src/modules/memory/index.ts#L108-L113), when `isChild` is true, `memory_recall` automatically excludes `user_profile` (and legacy `episode`/`belief`), restricting results to `workstream`, `behavior`, and `world` (and legacy `concept`/`procedure`).
     7. **Legacy graph compatibility**: When legacy `kinds` or `scope` is passed (and no typed `type`/`path`/`within` is specified), `memory_recall` preserves the existing `activation.recall` + `cue_embeddings` behavior ([`memory/index.ts`](../../apps/core/src/modules/memory/index.ts#L54-L85)) and legacy JSON array output shape so existing callers and tests (`pulse/tools.test.ts`, `memory/search.test.ts`) remain 100% compatible. When typed parameters (`path`, `type`, `within`, `after`, `before`, `includeHistorical`) are used—or for general untyped queries with typed matches—it returns structured typed hits (each tagged with `date`, `type`, `recordPath`, `fact`, `status`, `validFrom`, `validUntil`, `provenanceOrigin`), optionally accompanied by legacy `nodes` if relevant unmigrated legacy nodes match.

4. **Thin compatibility aliases**:
   - `memory_remember` and `memory_revise` ([`apps/core/src/modules/pulse/tools.ts`](../../apps/core/src/modules/pulse/tools.ts#L11-L121)): retained as deprecated aliases with updated descriptions steering the model to `memory_write` / `memory_forget`. Both gain the M3 `origin === 'owner'` gate and secret guard while preserving their existing parameter and response contracts (`{ changesetId, rejected, nodes }`).
   - `standing_order_set` ([`apps/core/src/modules/automations/tools.ts`](../../apps/core/src/modules/automations/tools.ts#L357-L378)): retained as a deferred thin alias that enforces `origin === 'owner'`, runs the secret guard, persists to `standing_orders`, and syncs into `behavior/rules` (Section 8).

#### 4.2 Additive protocol changes (`packages/protocol`)

All protocol changes are **strictly additive and optional** under [`packages/protocol/src/modules/memory.ts`](../../packages/protocol/src/modules/memory.ts#L14-L63) and [`packages/protocol/src/modules/mind.ts`](../../packages/protocol/src/modules/mind.ts#L1-L64):

- **Closed existing enums untouched**: `NodeKindSchema`, `NodeSourceSchema`, `EdgeKindSchema`, `ChangesetKindSchema`, `ChangesetOriginSchema`, and `MindModuleSchema` do **not** change.
- **New typed-memory schemas** (all compatible with [`packages/protocol/src/swift.ts`](../../packages/protocol/src/swift.ts)):
  - `TypedMemoryTypeSchema = z.enum(['world', 'user_profile', 'behavior', 'workstream'])`
  - `WorldEntityKindSchema = z.enum(['person', 'place', 'organization'])`
  - `WorkstreamLifecycleStatusSchema = z.enum(['active', 'paused', 'completed', 'archived'])`
  - `TypedFactStatusSchema = z.enum(['active', 'superseded', 'forgotten', 'archived'])`
  - `TypedFactProvenanceSchema = z.enum(['owner', 'backgroundTask', 'routine', 'pulse', 'internalFeedback', 'migration', 'sleep'])`
  - `TypedRecordSummarySchema`, `TypedRecordViewSchema`, `TypedFactViewSchema`, `TypedRecallHitSchema`
- **New methods added to `memory` contract** (existing `nodes`, `node`, `revise`, `forget` unchanged):
  - `memory.records`: `{ type?, within?, includeArchived?, cursor? }` -> `{ records: TypedRecordSummary[], next: MindCursor | null }`
  - `memory.record`: `{ path, includeHistorical?, cursor? }` -> `{ record: TypedRecordView, facts: TypedFactView[], next: MindCursor | null }`
  - `memory.recallTyped`: `{ query?, path?, type?, within?, after?, before?, limit?, includeHistorical? }` -> `{ record?: TypedRecordView | null, hits: TypedRecallHit[] }`
  - `memory.writeFact`: `{ type, fact, meta? }` -> `{ changesetId: MindId | null, action, recordPath?, factId?, supersededFactId?, redacted?, message? }`
  - `memory.forgetFact`: `{ type, fact, meta? }` -> `{ changesetId: MindId | null, status, recordPath?, factId? }`

### 5. Prompt injection and size budgets

Typed memory is injected via a new system prompt section **`section('typed_memory', ...)`** on the `memory` module ([`apps/core/src/modules/memory/index.ts`](../../apps/core/src/modules/memory/index.ts#L156-L170)). Because `memory` is installed immediately after `context` in [`apps/core/src/modules/index.ts`](../../apps/core/src/modules/index.ts#L48-L52), its section sits right after `wivyn` / `reply` / `soul` / `project` / `environment`, fulfilling the module-order comment at [`modules/index.ts`](../../apps/core/src/modules/index.ts#L40-L41).

**Why a module `section` instead of per-turn `<inner>` in `pulse/input.ts`?**

1. **Every turn receives it**: Routine turns (`admitRoutineTrigger`) and background-task report turns (`admitInternalReport`) bypass `conversations.input` (`buildMessageContent` is called only in owner `submitMessage`, [`conversations/submit.ts`](../../apps/core/src/modules/conversations/submit.ts#L258)), whereas module prompt sections run on every model request. Putting `typed_memory` in a system section ensures `behavior` rules and the record index are present on owner turns, routine turns, and background-task follow-ups alike.
2. **Prompt cache stability**: `user_profile`, `behavior`, and the path index change far less often than user messages, preserving provider prompt-cache prefixes (same rationale as [`context/index.ts`](../../apps/core/src/modules/context/index.ts#L11-L14)).
3. **Immediate forgetting**: Because the section renders from `memory.sqlite` before each request rather than being copied into `pi.user` entries, calling `memory_forget` or `pulse.forget` immediately removes a fact from the very next request without leaving stale copies in history or risking compaction reintroduction.
4. **No budget collision with `<inner>`**: [`pulse/input.ts`](../../apps/core/src/modules/pulse/input.ts#L30) retains its `INNER_TOKEN_BUDGET = 1200` for dynamic episodic/affective `<inner>` recall, and [`pulse/compaction.ts`](../../apps/core/src/modules/pulse/compaction.ts#L6) keeps stripping `<inner>` without stripping durable `user_profile` or `behavior` rules.

**Exact rendered layout and strict size cap (`TYPED_MEMORY_TOKEN_BUDGET = 1_600` tokens / `MAX_TYPED_MEMORY_CHARS = 6_400` chars)**:

Budget is allocated in strict priority order using [`estimateTokens`](../../apps/core/src/runtime/mind-tokens.ts) so a large entity/workstream catalog can never crowd out owner rules or profile facts:

1. **Header & tool guidance (~60 tokens)**: Brief instruction naming `memory_recall({ path })` / `memory_recall({ query })`, `memory_write`, and `memory_forget`, and reminding that secrets/PII are never stored in memory.
2. **`behavior` facts (Priority 1 — up to 600 tokens)**: All active `behavior` facts, formatted `- [YYYY-MM-DD] <fact>`, ordered deterministically (`valid_from DESC, id ASC`). Overflow appends `... (+N more behavior rules; use memory_recall({ path: "behavior/rules" }))`.
3. **`user_profile` facts (Priority 2 — up to 500 tokens; omitted for child subagents)**: All active `user_profile` facts, formatted `- [YYYY-MM-DD] <fact>`, ordered deterministically (`valid_from DESC, id ASC`). Overflow appends `... (+N more profile facts; use memory_recall({ path: "user_profile/owner" }))`.
4. **Compact path-only index of `workstream` and `world` records (Priority 3 — remaining budget, up to 440+ tokens, borrowing unused tokens from Priorities 1–2 while staying under the total `1_600`-token ceiling)**:
   - **Paths ONLY**—never fact bodies, aliases, or summaries!
   - Active/paused `workstream` paths (with `>= 1` active fact or explicit goal), ordered `updated_at DESC, path ASC` (e.g. `workstream/wivyn-m5-typed-memory, workstream/q4-tax-filing`).
   - Active `world` paths (with `>= 1` active fact), ordered `updated_at DESC, path ASC` (e.g. `world/person/alice-chen, world/organization/acme-corp`); omitted for child subagents, which receive `behavior` + `workstream` paths only.
   - Overflow appends `... (+N more; use memory_recall)`.
5. **No duplication with `standing_orders`**: When the `memory` module is active (`ctx.has('memory')`), [`automations/index.ts`](../../apps/core/src/modules/automations/index.ts#L287)'s `section('standing_orders', ...)` returns `undefined` because enabled `standing_orders` are already projected into `behavior/rules` (falling back to rendering `standing_orders` directly only if `memory` is disabled via `off: ['memory']`).

### 6. M3 provenance write gate

Typed memory enforces M3's five-kind durable provenance model ([ADR-0032](0032-feedback-provenance.md)) so that non-owner inputs can **never** masquerade as owner testimony or silently modify `user_profile` / `behavior`.

#### 6.1 Resolving verified provenance for active turns

[`conversations.activeTurnOf`](../../apps/core/src/modules/conversations/index.ts#L236-L267) currently inspects `Admissions.requests[].origin` and defaults missing origins to `'owner'`. M5 hardens this in two ways:

1. If `rootEntry.origin === 'pulse'` (exploration conversation in `Registry`), provenance is always `'pulse'`, even if a legacy admission row omitted `origin`.
2. Add an optional `taskId` parameter (or helper `conversations.provenanceOf(nativeId, taskId)`) that checks whether the executing task is an M3 `onYield` continuation (`wivyn.feedback` / `byTaskId`, [ADR-0032](0032-feedback-provenance.md)), returning `'internalFeedback'` rather than the parent turn's `'owner'` origin.
3. If `selfEntry.parent` is present (subagent conversation), provenance is `'delegation'`.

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
| `sleep` (consolidation) | Merge/expire existing owner-provenanced facts only | Merge/expire existing owner-provenanced facts only | Merge/expire/summarize | Merge/expire/summarize | `'owner'` (preserved on owner-fact merge) or `'sleep'` | `'reflected'` |

Additional provenance invariants:

- **No silent downgrade or cross-origin overwrite**: A non-owner turn (`routine`, `backgroundTask`, `pulse`) cannot `memory_forget` or `dedup_near_refined`-supersede a `world`/`workstream` fact if doing so would forge `'owner'` provenance; its own writes are always stamped with its true `provenance_origin` (`'routine'`, `'backgroundTask'`, `'pulse'`).
- **Defense in depth across three layers**:
  1. **Tool layer** (`pulse/tools.ts` for `memory_write`, `memory_forget`, `memory_remember`, `memory_revise`; `automations/tools.ts` for `standing_order_set`): resolves verified provenance from `conversations` before planning any mutation and rejects unauthorized origins immediately.
  2. **Planner & Mind participant validator layer** (`memory/typed.ts` and `memory/store.ts`): `memory`'s `participant.validate` rejects any `memory_facts` insert/update where `type IN ('user_profile', 'behavior')` and `provenance_origin NOT IN ('owner', 'migration')` (except `'sleep'` merging/expiring already owner-provenanced facts).
  3. **Post-turn introspection layer** ([`pulse/introspection.ts`](../../apps/core/src/modules/pulse/introspection.ts#L175-L290)): M3 already emits `owner: ''` in [`buildEvidenceTurns`](../../apps/core/src/modules/conversations/projections.ts#L789-L801) and excludes non-owner inputs in [`buildSettledRuns`](../../apps/core/src/modules/conversations/projections.ts#L844-L872). Any typed-memory proposals emitted by introspection for `user_profile` or `behavior` MUST include at least one verbatim `role: 'owner'` quote verified by `exactQuote` against an `origin: 'owner'` turn; `routine`, `backgroundTask`, `pulse`, and `internalFeedback` turns can never satisfy this check.
- **Evidence recording**: Every persisted fact writes at least one `memory_fact_evidence` row recording `(fact_id, conversation_id, request_id, provenance_origin, role, quote, start, end, created_at)`. When `memory_write` supplies `meta.quote` on an owner turn, Core validates it with `exactQuote` against the active turn; when omitted, Core still records durable turn provenance `(conversation_id, request_id, provenance_origin, role: origin === 'owner' ? 'owner' : 'wivyn', quote: '', start: 0, end: 0)` (or a scrubbed non-secret excerpt) so every fact has an auditable origin and rewind/forgetting hook.

### 7. Secret and sensitive PII guard

A deterministic, zero-dependency scanner (`apps/core/src/modules/memory/secrets.ts`) inspects **every field** of every incoming typed-memory write (`fact`, `meta.name`, `meta.aliases`, `meta.goal`, `meta.quote`), legacy `memory_remember` / `memory_revise`, `standing_order_set`, introspection proposal, sleep proposal, and legacy migration backfill **before** constructing any `Op` or `Rejection`.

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
- **Zero raw-secret leakage into `pulse.sqlite`**: Unlike normal schema rejections in [`pulse/tools.ts`](../../apps/core/src/modules/pulse/tools.ts#L94-L101), secret/PII rejections **must never** write the raw `fact` or `meta` payload into `pulse.sqlite`'s `changesets.rejected` column or stderr logs. If an audit entry is recorded, it records only the detected category list (`['token']`) and redacted reason (`secret_or_pii_blocked`), never the matched substring.

### 8. Migration and backwards compatibility

Migration preserves every existing byte of user data across `memory.sqlite`, `automations.sqlite`, and `self.sqlite`, while respecting strict module-private SQLite boundaries (`memory` never opens `automations.sqlite` or `self.sqlite` directly).

1. **Existing `memory.sqlite` `nodes` (`episode`, `concept`, `belief`, `procedure`)**:
   - All existing `nodes`, `edges`, `triggers`, `evidence`, `tombstones`, and `cue_embeddings` rows remain intact.
   - One-time idempotent startup backfill (committed as a Mind changeset after `pulse` journal replay completes, keyed by `UNIQUE(legacy_ref)` on `memory_facts`):
     - `episode` nodes: left in `nodes` (autobiographical substrate; not one of the four typed categories).
     - Active, non-rewound `procedure` nodes with `source = 'told'` and `scope IS NULL`: mapped to `behavior/rules` (`type = 'behavior'`, `provenance_origin = 'migration'`, `source = 'migrated'`, `legacy_ref = 'node:' || node.id`, `fact_date = localDay(node.created_at).date`, `valid_from = node.valid_from ?? node.created_at`).
     - Active, non-rewound `procedure` nodes with non-null `scope`: mapped to `workstream/<slug(basename(scope))>` (`type = 'workstream'`, `scope = node.scope`, `legacy_ref = 'node:' || node.id`).
     - Active `concept` and `belief` nodes: **not** blindly guessed into `user_profile` or `world` (to avoid polluting the always-on prompt with misclassified concepts). They remain searchable via `memory_recall`'s legacy fallback and can be promoted conservatively during sleep consolidation (Section 9) with `legacy_ref = 'node:' || node.id`.
     - Every migrated candidate passes the secret guard (Section 7) and write-time dedup (Section 3.2); nodes containing secrets are skipped rather than copied into always-on prompt sections.
2. **Existing `automations.sqlite` `standing_orders`**:
   - On `ready()` (after `automations` and `pulse` start), `pulse` reads all rows via `ctx.use('automations').standingOrders({ includeDisabled: true })` ([`automations/index.ts`](../../apps/core/src/modules/automations/index.ts#L254)) and projects each order into `behavior/rules` using `legacy_ref = 'standing_order:' || order.id`:
     - Rendered fact sentence: `order.title` + (optional `[order.scope]`) + `: order.instructions` + (optional `(Boundaries: order.boundaries)`), normalized to single-sentence form within the 1000-char limit and passed through the secret guard.
     - Enabled orders (`order.enabled === true`) project as `status = 'active'`; disabled orders project as `status = 'forgotten'` with `valid_until = order.updatedAt`.
   - **Live write-through bridge**: `automations` exposes an optional change listener or contribution callback (`onStandingOrderChanged`) consumed by `pulse` so calls to `automations.upsertStandingOrder`, `automations.deleteStandingOrder`, or `standing_order_set` keep `behavior/rules` synchronized in real time:
     - Updating an order's text forgets the prior `behavior` fact (`valid_until = now`) and writes the updated sentence (preserving temporal history).
     - Disabling or deleting an order transitions its `behavior` fact to `status = 'forgotten'`, `valid_until = now`.
   - Existing `standing_orders` table and `automations.standingOrders` / `upsertStandingOrder` / `deleteStandingOrder` RPCs continue functioning unchanged.
3. **Existing `self.sqlite` data (`narrative`, `relationship`, `dispositions`, `stances`, `expectations`, `owner_state`)**:
   - `self.sqlite` remains authoritative for Wivyn's learned self-model (`context/index.ts` `section('soul')` and `pulse/input.ts` ephemeral `owner_state`), with zero rows deleted or moved.
   - Boundary clarity: `self.dispositions` (`taste`/`habit`/`value`/`aversion` about Wivyn herself) stay in `soul`; owner-issued rules belong in `behavior/rules`; ephemeral `owner_state` (<6h mood/load/energy) stays in `<inner>`; durable owner facts belong in `user_profile/owner`.
   - During `self` review ([`pulse/review.ts`](../../apps/core/src/modules/pulse/review.ts)), `pulse` may supply read-only `user_profile` and `behavior` context so learned self-narrative and relationship summaries stay consistent with explicit owner facts without duplicating `self` rows into `memory_facts`.
4. **Tool and protocol compatibility**:
   - `memory_remember`, `memory_revise`, `memory_recall({ query, kinds, scope })`, `session_search`, and `standing_order_set` all remain available.
   - `memory.nodes`, `memory.node`, `memory.revise`, `memory.forget`, `self.portrait`, `automations.standingOrders`, and `pulse.changesets` keep identical signatures and semantics.

### 9. Sleep consolidation for typed memory

Write-time deduplication (Section 3.2) handles immediate exact and lexical near-duplicates, so sleep is no longer the sole deduplication path. Sleep Phase 1 (`sleepConsolidation` in [`apps/core/src/modules/pulse/consolidation.ts`](../../apps/core/src/modules/pulse/consolidation.ts#L25-L132)) is extended with a bounded typed-memory maintenance pass (`memory.consolidateTyped(...)`), committed inside the same `sleep_consolidate` changeset so [`pulse.revertSleep`](../../apps/core/src/modules/pulse/sleep.ts#L220-L229) rolls back both legacy and typed consolidation atomically:

1. **Deterministic hygiene pass (zero LLM calls; runs even when `modelNeeded === false`)**:
   - **Workstream archival**: Transition `workstream` records with `lifecycle_status = 'completed'` and `updated_at < now - 90 days` to `lifecycle_status = 'archived'` (removing them from the hot prompt index while keeping them openable/searchable via `memory_recall`).
   - **Empty record archival**: Transition `world` records with zero active facts and `updated_at < now - 30 days` to `lifecycle_status = 'archived'`.
   - **Alias hygiene**: Normalize and deduplicate `memory_records.aliases`.
2. **Model-assisted typed reflection pass (bounded token budget, runs when `modelNeeded !== false` and dirty/large records exist)**:
   - Select up to 8 typed records updated since `since` or exceeding active-fact density thresholds (`> 12` active facts for `world`/`workstream`, `> 15` for `user_profile`/`behavior`).
   - Ask the `mind` model for strictly schema-validated typed consolidation proposals:
     - **Semantic merge**: Merge paraphrased active facts within the same `record_path` that lexical dedup missed, by marking source facts `status = 'superseded'`, `valid_until = now`, `superseded_by = mergedId` and inserting one self-contained merged sentence (copying all `memory_fact_evidence` rows). **Provenance invariant**: merging `user_profile` or `behavior` facts is permitted *only* over facts that already carry `provenance_origin IN ('owner', 'migration')`, and the merged fact preserves `provenance_origin = 'owner'` (sleep can never invent new owner facts from non-owner turns).
     - **Temporal expiration**: Expire time-bound facts whose date/event has clearly passed (e.g. a dated one-off meeting scheduled in the past) by setting `status = 'forgotten'`, `valid_until = now`, `forget_reason = 'sleep_expired'`.
     - **Concise record summary**: Update `memory_records.summary` (<= 300 chars) on `world` and `workstream` records for fast scanning when opened via `memory_recall({ path })`.
     - **Conservative legacy node promotion**: Optionally propose promoting high-confidence unmigrated legacy `nodes` into typed records with `legacy_ref = 'node:' || node.id`, subject to the full provenance gate (owner-evidenced only for `user_profile`/`behavior`) and secret guard.
   - Every proposal passes secret scanning, provenance validation, and `rowParticipant` savepoint validation before journal append.

### 10. Test plan

1. **Schema, journal replay, ADR-0024 projection, and rollback**:
   - Pre-M5 `memory.sqlite` upgrades cleanly via Migration 9 without triggering `tamper` digest events (`rowMerkle` scope prefix transition).
   - Crash between `pulse.sqlite` journal append and `memory.sqlite` apply converges cleanly on startup replay with FTS/bigram indexes in sync.
   - `pulse.revert`, `pulse.revertSleep`, and `rewind` (`remember` and `erase` modes) properly compensate or tombstone `memory_records`, `memory_facts`, and `memory_fact_evidence`.
2. **Typed taxonomy, record resolution, and write-time deduplication**:
   - Writes succeed for all four types (`world` with `person`/`place`/`organization`, `user_profile`, `behavior`, `workstream`); unknown types and multi-sentence dumps are rejected.
   - `world` / `workstream` writes resolve existing records by `path`, normalized `name`, and unambiguous `alias`, merging new aliases without creating duplicate records; ambiguous aliases do not silently collapse distinct people.
   - Exact duplicate (case/whitespace/punctuation variants) creates zero new rows and merges evidence.
   - Near-duplicate with matching critical values merges cleanly; differing numbers, dates, versions, or negation polarity are **never** silently merged.
3. **Temporal correction (`valid_from` / `valid_until`)**:
   - `memory_forget` marks fact `forgotten` with `valid_until = now` while preserving historical row; `not_found` and `ambiguous` return explicit non-destructive results.
   - Correction (`memory_forget` + `memory_write`) hides old fact from default recall/prompt injection while returning both old (`validFrom..validUntil`) and new (`validFrom..null`) when `includeHistorical: true`.
4. **Recall ranking, substring fallback, filters, and open-by-path**:
   - Distinctive shared-term (IDF) scoring outranks high-frequency common-word overlap and incorporates `record_path`, `name`, and `aliases`.
   - Case-insensitive substring fallback matches short tokens (`Q4`, `UI`, `Go`), abbreviations (`CTO`, `K8s`), and IDs (`PR-155`, `ADR-0034`); CJK queries match via `memory_facts_bi` and substring fallback.
   - Filters (`type`, `within` exact/prefix, `after`, `before`, `limit`, `includeHistorical`) and single-record `path` open return dated, typed facts.
   - Child subagent `memory_recall` excludes `user_profile` (and legacy `episode`/`belief`).
5. **Prompt injection and budgets**:
   - `section('typed_memory')` includes `behavior` + `user_profile` facts and path-only index of `world` and `workstream` (asserting no `world`/`workstream` fact bodies leak into the system prompt).
   - Exceeding `TYPED_MEMORY_TOKEN_BUDGET` preserves `behavior` and `user_profile` priority and emits an explicit truncation count for overflowing index entries.
   - Immediate reflection after `memory_write` and immediate removal after `memory_forget`; no duplicate rendering with `automations`'s `standing_orders` section.
6. **M3 provenance write gate**:
   - `owner` turns and owner RPCs can write/forget all four types.
   - `routine`, `backgroundTask`, and `pulse` turns are rejected on `user_profile` and `behavior` writes/forgets, and allowed on `world` and `workstream` with their true non-owner `provenance_origin`.
   - `internalFeedback` (`onYield` continuation) and child subagents (`delegation`) are rejected on all typed memory mutations.
   - `standing_order_set` rejects non-owner turns.
   - Introspection cannot emit `user_profile` / `behavior` facts from non-owner turns.
7. **Secret and PII guard**:
   - Passwords, API tokens (`sk-...`, `ghp_...`, `AKIA...`, JWT, PEM private key), and Luhn-valid payment cards are rejected with `"saved elsewhere"`, and zero raw secret bytes appear in `memory.sqlite` or `pulse.sqlite` (`changesets.rejected`).
   - Emails, phone numbers, and granular street addresses are rejected (when pure PII) or scrubbed to `"saved elsewhere"` in both `fact` and `memory_fact_evidence.quote`.
   - City, country, timezone, dates, version numbers, dollar budgets, and non-Luhn IDs pass without false positives.
8. **Migration and backwards compatibility**:
   - Pre-M5 databases containing legacy `nodes`, `standing_orders`, and `self` rows upgrade with zero data loss and idempotent `legacy_ref` deduplication across repeated restarts.
   - Live `upsertStandingOrder` / `deleteStandingOrder` updates synchronize `behavior/rules` and preserve temporal history.
   - Existing `memory_remember`, `memory_revise`, `memory_recall({ query, kinds, scope })`, `memory.nodes`, `self.portrait`, and `automations.standingOrders` tests continue to pass.
9. **Sleep consolidation**:
   - Phase 1 merges paraphrased duplicates, expires past dated facts, writes concise `summary` text, archives 90-day-old completed workstreams, preserves provenance invariants, and rolls back cleanly on `pulse.revertSleep`.
10. **Protocol, Swift, and docs parity**:
    - `pnpm swift`, `packages/protocol/src/swift.test.ts`, `pnpm typecheck`, `pnpm test`, `pnpm build`, and `pnpm run docs` all pass.

### 11. Out of scope and deferred items

- **Approval flows, permission layers, or capability ceilings**: Explicitly prohibited by [ADR-0014](0014-v2-architecture.md) and [`AGENTS.md`](../../AGENTS.md).
- **macOS UI views for typed memory**: Deferred until the macOS frontend rewrite; only additive generated types in `Protocol.generated.swift` stay synchronized.
- **New vector embedding pipeline for typed facts**: Out of scope for M5; existing `cue_embeddings` on graph `nodes` stays intact and usable.
- **Retiring legacy `nodes`, `standing_orders`, or `memory_remember` / `memory_revise`**: Deferred until downstream callers and UI consumers migrate fully to typed memory.

## Consequences

- **Structured, durable personal-agent memory**: Entities (`world`), owner profile (`user_profile`), behavioral rules (`behavior`), and long-running initiatives (`workstream`) become first-class, deduplicated, bitemporal records instead of flat UUID nodes scattered across three stores.
- **Bounded, cache-friendly prompt footprint**: Every turn carries durable behavioral rules and owner context plus a compact path index of entities and workstreams under a hard token ceiling, fetching full record bodies only when needed via `memory_recall`.
- **Verifiable provenance and secret safety**: Coupling M5 directly to M3's provenance ledger prevents routines, background tasks, explorations, or `onYield` continuations from poisoning owner profile or behavioral rules, while the deterministic secret/PII guard keeps credentials and personal contact details out of both `memory.sqlite` and `pulse.sqlite`.
- **Single-journal durability with zero macOS breakage**: Keeping typed tables inside `memory.sqlite` under `rowParticipant` preserves [ADR-0022](0022-mind.md) and [ADR-0024](0024-journal-row-projection.md), while leaving closed protocol enums untouched guarantees unmodified Swift views compile without churn.
- **Known limitations and implementation trade-offs**:
  - Regex/heuristic secret and street-address detection cannot achieve 100% recall on obfuscated secrets or arbitrary international address formats; conservative patterns favor zero false positives on cities/dates/IDs while catching standard credentials, Luhn cards, emails, phone numbers, and common English/Chinese street formats.
  - Lexical near-duplicate merging intentionally stays conservative when numbers, dates, or negation polarity differ so temporal updates are not silently lost; true semantic paraphrases with disjoint vocabulary rely on sleep consolidation Phase 1.
  - Bridging `standing_orders` across `automations.sqlite` and `memory.sqlite` maintains dual persistence during transition (until `standing_orders` is eventually retired), requiring careful idempotent sync on startup and live updates.
