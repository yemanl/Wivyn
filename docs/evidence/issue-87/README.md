# Issue #87 — inspect saved automatic-memory sources

Implementation snapshot; acceptance is not certified by this coding environment.
The assigned Issue is [#87](https://github.com/Yeman-sker/Wivyn/issues/87).

## Delivered behavior

**Inspect automatic sources** opens one ephemeral inspector inside Memories. It
captures the validated memory UUID, revision, authority, original source and
optional latest automatic evidence. Original and latest roles have separate
labels/attribution; identical provenance shares both labels. User-maintained
records with automatic origin retain both automatic sources. Manual records
have no inferred source-turn inspector.

The injected `SourceRead` is wired in Renderer `main.tsx` to the existing explicit
`getConversation(conversationId)` bridge operation. `source-inspection.ts`
validates the entire `DesktopConversationSchema` envelope, requires its exact
conversation UUID, then requires exactly one matching request with an answered
committed outcome. Only that user message enters the view; assistant answers,
other requests and pending journal text never become excerpts. The evidence
hash is recorded attribution, without hash verification, extraction-span
reconstruction or an accuracy claim about current memory text.

List rendering does no source prefetch. Each explicit opening/retry reads at
most two distinct conversations, deduplicating original/latest roles within a
conversation. Independent replies expose loading/available/unavailable states;
failed-source retry retains successful excerpts. No automatic retry, source
subscription, new cache/index, logging or persistence is added. The inspector
has only a read port and cannot select, submit, approve, execute or write memory.
Existing bridge reads may reconcile their own exact matching pending journal
entry; those housekeeping semantics are unchanged.

Generations plus captured memory identity/revision/provenance fence asynchronous
successes and failures. Close, replacement, observed revision/provenance change,
record removal and panel/conversation-keyed unmount invalidate earlier replies.
Obsolete content is hidden during render and state is cleared before paint.
Opening again reads afresh. Loaded excerpts survive disconnection with explicit
freshness/connection copy; new failed reads report unavailability. Source states
are independent of memory mutation/recovery identity and existing navigation
locks. Ordinary chat state remains owned by the existing shell.

Native controls, a keyboard-scrollable selectable plain-text excerpt, polite
statuses, composition/229-safe Escape ownership, focus restoration with
`preventScroll`, wrapping, theme tokens, forced colors and reduced motion are
included. Editor/delete ownership remains first in the panel Escape handler.

## Acceptance and evidence map

The tests below are added and default-discovered; they have **not executed** in
this environment. They are source coverage, not reported passing evidence.

| Criterion | Connected implementation | Regression coverage |
| --- | --- | --- |
| A1: captured identity, authority and exact committed user text | Strict capture/lookup; labelled UUID/revision/authority and plain React text | `source-inspection.test.ts`: exact request/identity, Unicode/newline/HTML-like saved text; `MemoryManager.test.ts`: inert escaped rendering; Electron native extraction + A lookup while B is selected |
| A2: distinct original/latest roles and public identities | Two independently resolved sources with per-conversation deduplication | Helper tests for identical roles, same/different conversations, distinct requests/hashes; Electron accepted native correction in C, same UUID/later revision, both exact saved messages |
| A3: truthful attribution and manual/user authority | Explanation of saved messages, unverified hash and fallible current memory; user-maintained automatic-origin label; no manual inspector | Helper/static tests for manual and maintained records/copy; Electron user edit retaining original/latest evidence and manual exclusion |
| A4: necessary reads only; no new effects/persistence | Narrow read-only injection, explicit attempts, max two distinct reads; no prefetch/cache | Helper call-count and no-prefetch tests; Electron quiescent provider/extraction counters after native terminal work, selected B/draft/Find/filter/pin/reader and memory state preserved |
| A5: independent truthful failure and explicit retry | Full envelope/identity validation, exact unique request and answered outcome; bounded public errors | Helper malformed/wrong/missing/pending/failed/duplicate/rejected reply and partial failure tests; Electron failed reads/retry after graceful Engine termination |
| A6: invalidation, fresh reopen and disconnected loaded text | Generation/key fence, current-record check, render guard and layout cleanup | Held success/failure, close/replacement, revision/provenance/authority/removal and unsubscribe/reopen helper tests; Electron edit invalidation, conversation remount, retained excerpt/warning and fresh failed reopen |
| A7: chat/recovery isolation and existing write restrictions | No selection/submission/mutation port; original memory lock state retained | Electron B draft/Find/reader/filter/pins, ongoing native work, absent-admission journal byte equality and explicit same-ID recovery; unchanged existing memory uncertainty tests remain mandatory |
| A8: keyboard/focus/media/compact usability | Labelled controls/regions, polite status, Escape ownership, `preventScroll` close focus, wrapping/scoped CSS | Static labels/inert text; actual-window Enter/Space/Escape, composition/229, focus return, light/dark/forced colors/reduced motion at 760×560 and 900×700, retry focus after failure |
| A9: native Electron/restart/failure proof and exact-head gates | Five `tests/desktop/memory-sources.spec.ts` scenarios use unchanged shared fixture, real utilityProcess/Pi Durable/SQLite and offline provider | Native extraction/correction, archived-source lookup, user maintenance, full quit/keyless reopen with unchanged provider counters, disconnect, ongoing work and retained admission recovery are authored; complete execution and fresh independent review remain required |

## Commands actually executed here

Environment: isolated Linux task snapshot, Node **v22.22.3**, no installed
`node_modules`, pnpm, TypeScript compiler, Electron or Docker. No network or
dependency installation was available. No controller test output was supplied
with this initial implementation (`LOOP-ISSUE.json` has `review: null`).

- `node scripts/check-docs.mjs`: passed on the final documentation snapshot
  (**94 Markdown files, 545 local links**).
- `node --test apps/renderer/src/transcript-find.test.mjs apps/renderer/src/conversation-filter.test.mjs`:
  **5/5 passed**, existing adjacent chat Find/title-filter tests only. They do
  not execute or validate this new source inspector.
- `node --experimental-transform-types --check apps/renderer/src/memory/source-inspection.ts`:
  exit 0, TypeScript syntax transformation only.
- `node --experimental-transform-types --check apps/renderer/src/memory/source-inspection.test.ts`:
  exit 0, TypeScript syntax transformation only.
- `node --experimental-transform-types --check apps/renderer/src/memory/MemoryManager.test.ts`:
  exit 0, TypeScript syntax transformation only.
- `node --experimental-strip-types --check tests/desktop/memory-sources.spec.ts`:
  exit 0, TypeScript syntax stripping only.

Syntax checks do not prove TypeScript type safety, JSX rendering, contract
runtime behavior or Electron acceptance. The new helper/static tests require
installed contracts/Zod/React and the existing tsx runner. They could not run
here. Frozen installation, `pnpm run docs`, `pnpm typecheck`, `pnpm test`,
`pnpm smoke`, `pnpm build`, `pnpm bundle-check`, complete `pnpm e2e:isolated`
and a fresh independent Reviewer are controller-owned mandatory gates on the
exact final head. No full-suite pass, screenshots, traces or independent-review
result is claimed in this record.

## Limits

Conversation reads remain full and unpaginated. An inspector displays the exact
saved user message, not necessarily the extracted substring. The current offline
native extraction fixture emits full-message candidates, whose existing grammar
rejects multiline candidates; multiline saved-text lookup/rendering is covered
by focused helper/static tests, while native Electron creation uses a supported
single-line fact with Chinese, emoji and HTML-like text. No extractor, harness,
contract, storage, Engine, Main, preload, dependency or policy change is included.
No source navigation, background refresh, cryptographic verification, retention
repair, performance or model-quality claim. Existing SQLite/transcript retention,
keyless pending-work and native platform accessibility limitations remain.
