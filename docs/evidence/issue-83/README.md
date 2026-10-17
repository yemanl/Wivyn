# Issue #83: saved-conversation pins

This record covers the source implementation for
[Issue #83](https://github.com/Yeman-sker/Wivyn/issues/83), supplied controller/review
results for the recorded baselines and the retry focus/eligibility corrections.
It does not claim acceptance or a runtime pass for the revised source. The isolated task container
has Node 22.22.3, but no pnpm, installed project dependencies, TypeScript compiler,
Electron or Docker; network/dependency acquisition is unavailable. The controller
owns exact-source verification, retained synthetic artifacts and independent review.
No trusted fixture, E2E harness, dependency, governance or security-policy file was
changed, and no commit or PR was created.

## Connected source

[Shared v8 schemas](../../../packages/contracts/src/conversation-pins.ts) define
only fixed read and desired-state set operations, 32 unique public UUIDs, bounded
revisions and safe errors. [Native storage](../../../apps/engine/src/conversation-pins.ts)
uses the existing Harness's Session document `wivyn.conversation-pins` v1.
[Agent composition](../../../apps/engine/src/agent.ts) supplies the ordinary registry
inside each native write transaction. Its read/write queue orders reconciliation
after earlier mutation processing and drains before Harness close. An absent read
never acquires a document. Corrupt pins do not participate in chat startup and
cannot be repaired by reads/writes.

[Private service](../../../apps/engine/src/conversation-pins-service.ts),
[worker](../../../apps/engine/src/desktop-service.ts),
[Main](../../../apps/desktop/src/main.ts) and
[preload](../../../apps/desktop/src/preload.ts) retain sender/frame/app-URL checks,
strict payloads, correlation/expected kind and byte bounds. There is no pin HTTP
route, tool, provider send, SQLite reader outside Engine or secondary file.
V1–v7 and conversation/admission formats are unchanged.

[Pin controller](../../../apps/renderer/src/conversation-pins.ts) captures the
original desired-state request, fences reads by mutation epoch/read order/revision,
and explicitly gates retry eligibility on a valid, current reconciliation read
showing the original desired state remains unmet. Starting a mutation or another
reconciliation clears eligibility; unavailable reconciliation disables writes.
Premature, retargeted and no-longer-needed retry calls are rejected in the
controller, independently of the mounted control.
[Pure ordering](../../../apps/renderer/src/conversation-pin-order.ts) stably
partitions the full registry list before the existing title filter.
[App](../../../apps/renderer/src/main.tsx) retains the full list for current metadata
and selection, gives Pinned text an accessible button description, and keeps the
existing navigation locks. Saving/uncertain controls use guarded aria-disabled to
retain focus; disconnection, unavailable state and navigation locks use native
disabled. [ConversationPinControls](../../../apps/renderer/src/ConversationPinControls.tsx)
keeps retry mounted and focusable during saving and reconciliation, using guarded
`aria-disabled` until retry is eligible, and retains focus through failure. On
completion, its stable callback ref checks the removing node's actual focus
ownership before transferring focus to the nearby Pin/Unpin button using
`preventScroll`. A user who moved focus elsewhere keeps it. Pin controls remain
type=button with composition/keyCode 229 guards; native availability/navigation
locks still apply.

The installed Pi Durable 1.2.0 source/declarations are unavailable here. The adapter
reuses native `defineDoc`/`snapshot`/`commit`/`tx.doc` calls from the existing memory
and conversation adapters and their recorded installed-API evidence. Its new
native tests were reported passing for the recorded baseline by the supplied
independent review below. Syntax checking cannot demonstrate native transaction
semantics or establish a runtime pass for revised source.

## Acceptance map

The acceptance map identifies source coverage and separates supplied baseline
results from locally executed checks. The seven native Desktop scenarios are automatically discovered in
[conversation-pins.spec.ts](../../../tests/desktop/conversation-pins.spec.ts), using
the unchanged shared `_electron.launch` fixture, actual Engine utilityProcess,
Pi Durable/SQLite and deterministic loopback provider. They submit real messages
and inspect committed histories; no `window.wivyn` mock or metadata/snapshot
replacement is used. The existing before-admission fault and authentic historical
legacy adapter are reused without test-host changes.

| Criterion | Implementation and regression coverage | Available evidence |
| --- | --- | --- |
| A1 accessible selected pin/unpin, indicators and truthful states | Mounted keyboard/media journey; text indicator and accessible description; controller tests cover saving/unknown/unavailable and no saved claim for a different selection | Supplied baseline review: PASS; revised source not run in Electron |
| A2 stable UUID order, unpin restoration and unchanged chat metadata/history | Exact ordered row UUID assertions, duplicate-title histories, list/timestamp/history equality; pure ordering checks; native capacity/serialization tests | Two local pure tests passed; supplied baseline review: PASS |
| A3 existing literal title filter/count/lifetime, hidden selection and archives | Filter-after-order; draft/Find/reader journey pins selected-outside-filter A and B, archive/restore restrictions, Pinned excluded from matching | Local matcher tests passed; supplied baseline review: PASS |
| A4 complete keyless restart and genuine pre-feature preservation | Normal shutdown/relaunch; authentic `seedLegacy` DB reopened twice without pins, then first pin and repeated reopen; extended native legacy test retains root/admissions/answer/pending identities | Supplied baseline review: PASS; revised suite not run here |
| A5 atomic native desired-state, monotone/idempotent revisions, concurrency, capacity and invalid IDs | `conversation-pins.test.ts` covers concurrent set/unset/read, capacity/refusal/replacement, duplicate/corrupt/extra/unknown/hidden IDs and reopen; strict Contracts tests cover input/reply bounds | Supplied baseline review: PASS; revised suite not run here |
| A6 stale reads, ambiguous target-bound retry, selection changes and disconnect | Native/message-port tests hold reconciliation after a lost committed ACK and an undelivered request, asserting no extra writes before settlement and retry only for an unmet result; existing epoch/selection/refusal/unavailable/disconnect tests retained | Latest supplied review: FAIL on premature retry; explicit eligibility correction and new connected regressions not run here |
| A7 drafts, Find, reader, request identities, running work and locks | Per-chat draft/Find/reader checks; retained before-admission journal bytes and same-ID retry after full restart; running provisional generation pin/reorder without cancel/retry; uncertain-memory lock journey; shared memory/proactive lock remains enforced in pin controls | Local matcher tests passed; supplied baseline review: PASS |
| A8 compact geometry, keyboard/focus, themes/forced colors/reduced motion and IME | 760×560 and 900×700 real-window journey, themes/media, composition guards and ordinary mutation focus; new mounted retry start/failure/success and moved-focus regression | Latest supplied review: PASS including mounted retry focus; checking-interval assertions added, revised mounted test unexecuted here; native OS IME/screen readers unverified |
| A9 private-only, legacy compatibility, isolation, corrupt-store preservation and no provider/tool call | HTTP private-port rejection and route absence; corrupt native document retained while chat/list work; legacy protocol tests preserved; existing Desktop bridge allowlist extended exactly with pins/read/set and foreign-window read rejected; real pin journeys assert provider call counts | Supplied baseline review: PASS including bundle/HTTP/isolation; revised suite not run here |
| A10 full exact-source verification, complete isolated suite, fresh Reviewer and accurate docs | STATUS, Architecture, Contracts, four package READMEs and this record updated; default test discovery retained | Latest baseline gates passed; independent review requires reconciliation-before-retry correction; revised gates/review not demonstrated here |

## Supplied controller validation

The review payload for `d4fcc49a816a8084b5916be1c99e4e29bec145c2` contains a real
controller run: frozen dependency installation succeeded; documentation passed
(92 Markdown files, 538 local links); Contracts, Renderer and Web package
typechecks passed. Engine typechecking then failed with TS7022 at
`apps/engine/src/conversation-pins.test.ts:118`: the HTTP `response` variable was
inferred as implicit `any`. The command exited 2. Desktop-spec typechecking and
later runtime/build/bundle/Electron gates are not shown as executed in that log.

The regression now annotates the fetch result as `Response`, giving TypeScript an
explicit type at the reported inference boundary. It still sends real POST
requests to all three forbidden pin routes and requires each HTTP status to be
404. No cast, suppression, compiler option, assertion removal or harness change
is involved. No extra test duplicates this type annotation; the existing native
HTTP regression remains in default discovery and the normal typecheck covers it.
The supplied run does not demonstrate a typecheck pass for the revised source.

## Supplied independent review and retry focus

The supplied review for `4f923dbd5357461d78332b3ba9ec74e2dbbfd609` reports matching
source/diff identity (`bca79ef2b3c648cc3ceff90f29d0574001bd04dd527d51bf5b54ed64c6ab7798`)
and successful frozen installation, docs, full typecheck, 458 core/integration
tests, 21 script tests, smoke, build and bundle-check. One additional macOS-only
script test was skipped on Linux. All 71 isolated Electron tests passed in 14.5
minutes, including the seven native pin journeys. These are results reported by
the supplied Reviewer from actual controller logs, not commands run here. The raw
logs and screenshot/trace binaries remain in controller storage.

That review passed A1–A7 and A9 but requested rework on A8/A10: the explicit retry
button unmounted synchronously when `saving=true`, losing its keyboard focus.
`ConversationPinControls` now owns the shared production control markup and the
focus handoff described above. No controller, IPC, store or fixture changes are
needed for this UI correction.

The new [mounted retry regression](../../../tests/desktop/conversation-pin-focus.spec.ts)
uses the unchanged actual Electron fixture, then bundles the production control
component into a separate test-owned region of the same real window. Controlled
presentation props exercise waiting, repeated activation, failure and successful
completion; real Tab/Enter/Space events check focus during each transition. It
also moves focus to the actual sidebar filter before replies and verifies that
neither failure nor completion redirects it. The test checks actual Engine pins
and provider request count remain unchanged. It never replaces `window.wivyn`,
Engine metadata/snapshots or the existing app root and adds no production fault
API. Its synthetic view states are focused component coverage, not evidence of a
new native commit or a substitute for the seven original end-to-end journeys.

The new mounted test and corrected component cannot run in this container without
dependencies/Electron. Baseline passing results do not establish revised-source
acceptance; the original full gates and fresh review requirements remain intact.

## Supplied latest review and reconciliation-before-retry

The supplied review for `412c8a3cacad778a34992712abf4deeb44dd3624` reports matching
changed-file hashes and diff digest
`a0ace40c5614be0065b20ef8f49996a42ba5070a8798ad3b8766d82ab58368c5`.
It records successful frozen installation, docs, typecheck, 458 core/integration
tests, 21 script tests, smoke, build, bundle-check and all 72 isolated Electron
tests in 14.5 minutes. One additional macOS-only script test was skipped on Linux.
The previous mounted retry-focus regression passed. These are supplied results
for that head; the raw logs and artifacts remain with the controller.

That review passed A1–A5/A7–A9 and required A6/A10 rework: clearing `saving` before
awaiting reconciliation enabled a second write during the authoritative read.
`retryEligible` now remains false through that interval, and both the controller
and production button require eligibility for an explicit retry. Only a valid,
current read showing unmet intent enables it; committed intent removes uncertainty
without another write, while an unavailable read leaves writes disabled.

Two new automatically discovered connected native/message-port tests hold the
post-mutation read reply. One loses a real committed ACK; the other loses the
request before dispatch. Both use actual native pin reads, assert zero extra
writes during the held interval, then verify that only unmet intent allows an
explicit same-state retry. They also reject a stale retry after committed intent
is confirmed. Existing unavailable-read coverage now asserts retry remains blocked.
The mounted production-control test adds the `saving=false`, reconciliation-pending
interval and checks focus plus guarded Enter/Space activation before eligibility.
No bridge, native storage, dependency or trusted harness change is involved.
These new dependency-backed assertions have not run in this coding container.

## Executed checks

- A transient controller scheduling probe on the revised source passed committed
  ACK loss, unmet intent and unavailable-read cases, including zero extra writes
  while waiting, retry eligibility after settlement and recovery from unavailable
  state. It used valid in-memory fixtures and an identity schema stand-in through
  Node module hooks because dependencies are absent. This is controller scheduling
  evidence only, not Contracts, native, message-port or mounted UI execution.
- `node --test scripts/conversation-pins.test.mjs`: **2 passed**, 0 failed.
- `node --test apps/renderer/src/conversation-filter.test.mjs apps/renderer/src/transcript-find.test.mjs`: **5 passed**, 0 failed.
- `node --experimental-transform-types --check <path>`: exit 0 for new
  Contracts pin schemas/tests, Engine pin store/service/native/client tests,
  renderer pin controller/order, Desktop pin spec, and touched Engine agent,
  worker, conversations test, Desktop Main/preload/base spec, Contracts index
  and renderer hook. This parses `.ts` syntax only; it is **not** a typecheck,
  build or JSX validation.
- `node --experimental-transform-types --check tests/desktop/conversation-pin-focus.spec.ts`:
  exit 0 for the new mounted regression. JSX/component bundling and browser
  execution were not available locally.
- `node scripts/check-docs.mjs`: passed after the documentation updates.

No dependency-backed command was run inside this coding container. The supplied
controller results above are separate evidence for their recorded source only. Mandatory reproduction
remains frozen dependency installation, `node scripts/check-docs.mjs`,
`pnpm typecheck`, `pnpm test`, `pnpm smoke`, `pnpm build`, `pnpm bundle-check`, and
the **complete `pnpm e2e:isolated` suite** through the existing trusted isolated
infrastructure, followed by a fresh independent Reviewer. Controller logs,
screenshots/traces, environment/results, JSON/HTML reports and reviewed source
identity must be attached to A1–A10 before acceptance. This record creates no
placeholder screenshots, logs, run IDs or fabricated evidence.

Pin changes are local metadata, with the existing SQLite durability limits.
No encryption, power-loss guarantee, native OS accessibility certification,
large-history measurement, pagination or broader organization/search feature is
claimed. Ordinary drafts/Find/filter queries remain ephemeral, and an unresolved
pin operation can lose its in-window retry description on quit; any committed pin
set is re-read on relaunch.
