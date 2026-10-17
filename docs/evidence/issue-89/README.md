# Issue #89: inspect current enabled-Skill instructions

This snapshot implements the explicit instruction viewer and one strict private
v9 read route. It does not claim merged acceptance, full-suite validation or an
independent review. Controller-supplied validation for the earlier source is
recorded below, separately from checks executed in this coding snapshot.

## Connected behavior

The owner enables a local Skill through existing native settings, then explicitly
opens **Inspect instructions** in Skills & actions. Preload creates the strict
correlation-bound request; Main checks the owning sender/frame/app URL and exact
argument count; the worker delegates to the private Agent's existing loader.
The canonical returned enabled ID must match the captured request. Full serialized
requests/replies are bounded to 4,096/131,072 UTF-8 bytes, including envelopes.
V1–v8, HTTP and model tools retain their contracts. Fixed safe errors and limits
are described in the [v9 protocol](../../CONTRACTS.md#private-skill-instruction-inspection-v9-issue-89).

The single ephemeral viewer renders the exact normalized/frontmatter-free body
as inert selectable text with name, public ID and relative path. Opening never
enables a Skill or invokes a model/tool/task. Every explicit open/retry clears
old text and performs one instruction lookup. Metadata polls do not fetch bodies.
Current local instructions are untrusted, grant no permissions and do not prove
historical model context or compliance. No durable state, source logging or
renderer persistence is added.

Generations and disposal fence delayed success/failure. Close, another Skill,
conversation/panel unmount, observed disablement/removal/replacement and initiated
disable clear old content. Existing settings mutation/reconciliation remains
independent and cannot restore an old body. Identical discovery preserves
reading/focus; disconnect retains loaded last-read text with a warning, while
new failed reads produce unavailable copy. Existing chat/admission/work owners
remain independent.

## Acceptance map

The dependency-backed tests below were not executed in this coding snapshot.
The supplied controller run executed the earlier source: core tests passed, but
all five instruction-viewer journeys stopped at enablement activation. The map
describes retained coverage; the supplied results and correction are recorded
below and do not establish acceptance of the revised Desktop tests.

| Criterion | Implementation | Regression source |
| --- | --- | --- |
| A1: enabled explicit viewer, exact/inert body and metadata, disabled exclusion | `Capabilities.tsx`, `SkillInstructions.tsx`; unchanged loader supplies exact DTO | Static `features/actions/skill-instructions.test.ts`; first Electron journey compares exact normalized Unicode/newline/long/HTML-like text and ID/path, rejects disabled direct reads |
| A2: private current exact enabled identity and safe existing loader failures | `agent.capabilities.readSkill`, `skill-inspection-service.ts` delegate directly to the unchanged loader | `skill-inspection.test.ts`: real Harness/settings, keyless reopen, disabled/old/unknown IDs, removed configuration, real replacement, corrupt settings, full-body invalid UTF-8/control text, oversized/changed/missing files; retained loader/path-policy/native model-read tests |
| A3: strict versioned schemas, sender/frame/URL/argument guards, correlation/kind/identity/bytes, no HTTP route | `skill-inspection.ts`, worker/Main/preload route and existing outstanding-request map | `packages/contracts/src/skill-inspection.test.ts`: strictness, legacy v5/v8, escaped envelopes, wrong correlation/ID/kind/size; service rejects fabricated disabled/wrong-ID DTOs; existing Electron boundary journey adds method argument/malformed/oversized and untrusted-window read denial; native HTTP 404/private boundary and sticky-history tests |
| A4: one explicit lookup, metadata-only polling, no provider/mutation/persistence effects | Controller's sole injected port is `read(id)`; direct loader read has no mutation | `skill-inspection-client.test.ts`: no prefetch, exactly one call per open/retry, no repeated loading retry; native settings/chat/tasks/file equality; Electron quiescent provider/extraction counts and unchanged enablement |
| A5: loading/success/unavailable, no stale/description substitute, same-ID explicit retry and truthful copy | Read clears body before await; fixed unavailable copy; canonical DTO revalidation | Held/malformed/wrong-ID/disabled/name/path/rejected controller tests; static loading/error/body/copy assertions; Electron disconnected failed read/retry |
| A6: lifecycle/disable/replacement fences, same-ID refresh preservation and disconnect freshness | Generation/disposal/observe/invalidate methods; panel key; close; initiation invalidation; connection prop | Held A→B success/failure, close/disposal/disable/remove/replace/initiation regressions; Electron real replacement/disable, same-ID polls retaining focused reader/scroll, panel remount, disconnect retained body then failed fresh read |
| A7: chat, recovery and running-work state retain owners | No selection/submission/mutation/recovery ports in inspector; existing settings epochs retained | Electron draft/Find/reading/filter/pins/selection preservation, ongoing held native work completing after inspection, byte-identical admission journal and explicit original-ID recovery after full restart; existing Action/settings recovery suites remain required |
| A8: keyboard/status/focus/composition/media/compact usability | Labelled native controls and body viewport; live status/errors; local composition/229-safe Escape; preventScroll close/fallback; scoped theme/forced-color/reduced-motion CSS | Static labels/inert text; real-window keyboard Enter/Space/Escape, composition/229, reader focus/scroll, close return, retry failure focus, light/dark/forced colors/reduced motion at 760×560 and 900×700 |
| A9: real isolated Electron persisted enablement/fresh read/restart/failure/recovery and exact-head independent acceptance | Five `tests/desktop/skill-inspection.spec.ts` journeys use the unchanged fixture and real Engine/SQLite; existing native model-read journey retained | Complete keyless Electron+Engine quit/reopen, exact fresh identity/body, actual file replacement/disable, graceful Engine disconnect and retained admission recovery are authored; full suite and fresh independent Reviewer are still required |

## Commands actually executed here

Environment: isolated Linux snapshot, Node **v22.22.3**, no `node_modules`, pnpm,
TypeScript compiler, Electron or Docker. Network/dependency installation is not
available. These local checks are distinct from the controller-supplied
validation recorded below.

- `node --test apps/renderer/src/transcript-find.test.mjs apps/renderer/src/conversation-filter.test.mjs`: **5/5 passed**. These are existing adjacent chat regressions, not feature runtime validation.
- `node --experimental-transform-types --check <file>`: passed for 13 changed/new `.ts` source/test files across contracts, Agent/worker/service, Main/preload, the Renderer controller and static test. Syntax transformation only.
- `node --experimental-strip-types --check tests/desktop/skill-inspection.spec.ts` and the changed `tests/desktop/desktop.spec.ts`: passed, syntax stripping only.
- `node scripts/check-docs.mjs`: passed, **95 Markdown files / 558 local links**.

The 13 syntax-transformed files were:

```text
packages/contracts/src/skill-inspection.ts
packages/contracts/src/skill-inspection.test.ts
packages/contracts/src/index.ts
packages/contracts/src/capabilities.ts
apps/engine/src/agent.ts
apps/engine/src/desktop-service.ts
apps/engine/src/skill-inspection-service.ts
apps/engine/src/skill-inspection.test.ts
apps/engine/src/skill-inspection-client.test.ts
apps/desktop/src/main.ts
apps/desktop/src/preload.ts
apps/renderer/src/skill-inspection.ts
apps/renderer/src/features/actions/skill-instructions.test.ts
```

The contract/controller/service/static tests require the installed packages
and existing tsx runner, so they could not execute locally. Syntax checks do not prove
TypeScript safety, JSX rendering or native/Electron behavior. Frozen installation,
`pnpm run docs`, `pnpm typecheck`, `pnpm test`, `pnpm smoke`, `pnpm build`,
`pnpm bundle-check`, the complete `pnpm e2e:isolated` suite and a fresh independent
Reviewer remain mandatory controller gates on the exact final head. No full-suite
pass, screenshot/trace artifact or independent-review outcome is claimed here.

## Supplied controller validation and asynchronous-toggle correction

The review input supplies logs for source
`67bc96194488b5ab0ea6b7aebf12bc097883ee10`. Those logs show frozen dependency
installation, **510 core/integration tests passed**, **21 script tests passed
and one platform skip**, and successful smoke, build and bundle-check commands.
The complete isolated Electron suite finished with **83 passed / 5 failed** in
17.0 minutes. All five failures were the new instruction-viewer journeys,
stopping in the shared enable helper at `locator.check` with “Clicking the
checkbox did not change its state.” That run is a failed Desktop result.
The supplied excerpt does not demonstrate any of the five journeys beyond that
activation, and it does not validate this revised source. Full logs and synthetic
screenshots/traces remain in controller storage, outside this task snapshot.

The existing Skill checkbox is controlled by confirmed Engine settings. Its
change handler waits for `setSkill` before updating `checked`, so the click can
complete while React still displays the prior committed state. Playwright's
`check()` requires the desired state at click completion and can fail before the
asynchronous acknowledgement. Existing native Skill tests already use a click
followed by retrying state assertions.

The shared instruction-test helper now captures the exact Engine Skill ID and
initial enabled state, checks the initial UI state, performs **one UI click**,
then polls read-only discovery for that same ID's persisted desired boolean.
It separately waits for the checkbox and inspection-action state. Both enable
and disable use this path. No mutation is retried, no direct settings mutation
replaces UI interaction, and no wait/timeout, fixture, harness, product logic or
assertion gate is weakened. Every exact-body/identity, provider-counter,
replacement/disablement, focus/media, full keyless restart, chat/work and retained
admission assertion in the five journeys remains in place.

For this correction, `node --experimental-strip-types --check
tests/desktop/skill-inspection.spec.ts` passes (syntax only), and
`node scripts/check-docs.mjs` passes (**95 Markdown files / 559 local links**).
The corrected Electron journeys cannot run in this dependency-free container;
no corrected Desktop or full-suite pass is claimed.

## Limits

Inspection displays current local normalized instructions only; it cannot
reconstruct a historical version or prove model obedience. Loaded text may
become stale until an explicit read or observed metadata invalidation. Enablement,
path/identity policy, file-size limits and sticky privacy remain loader/Engine
owned. Filesystem budgets are cooperative and cannot forcibly interrupt a blocked
OS call. Stable owner-controlled trees remain required; hostile ancestor swaps,
network filesystem behavior, native macOS IME/screen readers, Windows and packaged
release behavior are not newly certified. No dependency, governance, security
policy, workflow, Docker/E2E harness or permission changes are included.
