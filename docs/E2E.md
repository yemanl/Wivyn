# Desktop E2E verification

**Status:** Electron foundation merged via PR #14; temporary shell via PR #16; read-only tools/private-IPC regression via PR #20. Merged PR #22 retains eleven earlier scenarios and adds ten multi-conversation scenarios; Issue #27 adds six memory scenarios (twenty-seven total). See [current evidence](evidence/issue-21/README.md); historical [Issue #13](evidence/issue-13/README.md), [Issue #18](evidence/issue-18/README.md) and [Issue #19](evidence/issue-19/README.md) evidence is retained. Windows, release packaging, native IME and screen-reader certification remain separate gates.

## Reproduce

Use Node 22.22.3 and pnpm 10.6.0. On macOS, unattended/Coding Agent
runs **must** use the existing OrbStack Docker CLI:

```sh
docker context show
docker info
pnpm e2e:isolated
```

OrbStack must already be running; this command does not install/start it or
change host settings. No Colima, Docker Desktop, XQuartz, Playwright MCP or
additional skill is needed. The host needs Node/pnpm and Docker; Linux Electron
and its dependencies are installed inside the image. First build downloads
Node/pnpm/Electron, Debian libraries and fonts; allow time and disk space.
Electron downloads honor standard Docker build proxy configuration; proxy
settings do not enter the runtime. Dependency layers are reused after source edits.
The image pins Node's multi-platform digest and pnpm; the frozen lockfile pins
application dependencies. Debian Bookworm package updates are not an immutable
snapshot. See [runner inputs and sandbox profile](../tests/isolated/README.md).

The runner builds a source-only image, runs as non-root under Xvfb, and invokes
**the complete existing `pnpm e2e:desktop` suite**. Docker chooses its native
Linux architecture (arm64 on Apple Silicon OrbStack, amd64 on Intel engines);
no platform override or silent emulation. Reserve roughly 4 GiB or more for
Docker; the runner provides private 1 GiB shared memory and a 512-process limit.
Actual tested architecture/results and remaining gaps are in
[Issue #41 evidence](evidence/issue-41/README.md).

No host mounts, GUI/X11/Wayland sockets, display/clipboard integration, Docker
socket, host namespaces or host environment variables enter the runtime.
The `.dockerignore` allowlist excludes `.env`, `.git`, node_modules, data,
SQLite and credential files. The runtime network is disabled; its local fixture
uses container loopback. Only image dependency installation uses network.
Renderer security remains unchanged. The isolated fixture explicitly enables
Chromium's sandbox; the checked-in default-deny seccomp profile permits the
three namespace syscalls needed for its nested sandbox, without privileged
mode, additional capabilities or `--no-sandbox`.

The script returns the test exit code, stops/removes the container and removes
its per-run image tag on success, failure, SIGINT or SIGTERM. Build is bounded
to 15 minutes and test execution to 30 minutes. Unique artifact directories
prevent stale reports from impersonating a new pass:

```text
e2e-artifacts/run-<unique>/
  environment.json   # host/daemon architecture and container name
  build.log
  electron.log
  result.json        # exit code, including interrupted runs
  test-results/      # screenshots, traces, metrics, desktop-report.json
  playwright-report/desktop/index.html
```

Directories are copied using `docker cp`, owned by the invoking host user;
there is no writable host mount. Failure/interruption still attempts both
artifact exports; an early build/boot failure may have logs but no report.
No global latest-report path is reused. Inspect a particular run:

```sh
pnpm exec playwright show-report e2e-artifacts/run-<unique>/playwright-report/desktop
pnpm exec playwright show-trace e2e-artifacts/run-<unique>/test-results/desktop/<case>/trace-1.zip
```

If Docker CLI/daemon is unavailable, check `docker info` and the selected context;
start OrbStack yourself. Build errors are in `build.log`; launch/sandbox/test
errors are in `electron.log` and the reports. Fix the environment or report the
blocker; **never fall back to native macOS GUI** or disable the sandbox. The runner resolves Docker's effective endpoint (explicit `DOCKER_CONTEXT` takes
precedence over `DOCKER_HOST`, then the selected context) and rejects anything
except an absolute local `unix:///...` socket before building or uploading source.
Use the local `orbstack` context. Every operation, including signal cleanup, is
pinned to that socket. Builds explicitly use `--builder default`, Docker's
daemon-bound driver, ignoring selected remote buildx builders, `BUILDX_BUILDER`
and `BUILDKIT_HOST`; Docker endpoint/TLS overrides are removed from child
processes after resolution. No remote opt-in is provided. The local socket and
Docker CLI/configuration are trusted: this does not detect a deliberately
configured local socket proxy to a remote service. Ordinary Docker layer caching remains; run directories remain
for review and may be removed deliberately after inspection. After SIGKILL or
host power loss, use the recorded container name to inspect and remove only
that run (`docker rm -f <recorded-name>`, then `docker image rm <name>:local`).
No automated cleanup can handle a killed supervisor or unavailable daemon.

## Concurrent agents in existing worktrees

Each agent runs `pnpm e2e:isolated` from its own existing worktree. Every
invocation generates a UUID container name and its own image tag; Docker can
reuse cached layers without a mutable shared tag. There are no fixed host ports,
shared volumes or cross-worktree locks. Two invocations from one worktree also
export into distinct `e2e-artifacts/run-*` directories; builds happen inside
separate container filesystems, not in the host worktree's `dist/` directories.
Cleanup targets only that invocation's container and image tag.

Each container owns its Xvfb, Xauthority, X11 sockets, Electron/Engine processes,
fixture ports, clipboard and temporary test data. The display number can be
`:99` in several containers: private mount/IPC/network namespaces keep those
servers independent. Globally different display numbers are unnecessary.

Concurrent builds and Electron suites share host CPU, RAM, Docker cache and
disk bandwidth. The 1 GiB `/dev/shm` setting is a capacity, not a RAM reservation
or container memory limit. Leave headroom for macOS, the owner’s applications,
other agents and Docker build processes. Start with two runs; increase only
while observing `docker stats` for the specific containers and host memory
pressure. Five runs are a scalability target, not a requirement or a measured
capacity guarantee. Do not add scheduling/queues or stop unrelated containers.
See [measured concurrency and resource constraints](evidence/issue-41/concurrency.md).

For optional manually dispatched hosted Linux reproduction, the commands remain:

```sh
pnpm install --frozen-lockfile
pnpm exec install-electron
xvfb-run -a pnpm e2e:desktop
```

The command entrypoint, direct Playwright configuration and shared Electron
fixture reject native macOS runs before a window opens. Fixture import also
blocks default CLI discovery without `-c`, including
`pnpm exec playwright test tests/desktop/desktop.spec.ts --list`; the launch
method checks again immediately before starting Electron. The macOS regression
runs only `--list` and the guarded command, without launching a GUI. Only the owner, after explicitly choosing a
native GUI session (including focus/clipboard effects), may use:

```sh
WIVYN_ALLOW_NATIVE_E2E=1 pnpm e2e:desktop
```

Agents must not set that flag during unattended implementation/validation.
A clipboard sentinel check requires separate owner consent; do not overwrite
the owner's existing clipboard to validate isolation.

The one E2E command builds contracts, existing HTTP Engine/web diagnostic, local React renderer and Electron main/preload. It additionally builds a separate test host for fault cases and discovers every `tests/desktop/*.spec.ts`, including desktop, workspace, conversations and memory scenarios. Electron 44.7.2 and Playwright 1.64.1 are pinned in the lockfile. Playwright's Electron API is **experimental**.

Every launch calls `_electron.launch` and `firstWindow`, using built local assets and the actual Electron executable. It never uses `page.goto` against Vite, mocks `window.wivyn`, or replaces Pi Durable with a fake store. The offline chat-completions fixture supplies model responses through the real Pi Durable 1.2.0 Harness and engine-owned node:sqlite in Electron utilityProcess. Embedded Node is 24.21.0; no system Node child runs the desktop Engine. Development launches this same built app.

## Assertions

| Scenario | Observable verification |
| --- | --- |
| Boot/keyless/security | Actual window, readable conversation, disabled sending, sandbox/context isolation, no require/process/raw IPC; CSP blocks HTTP; popup/permission/navigation denial; malformed submit and extra-window sender rejected |
| Answer/restart | Role-based composer sends synthetic input; committed answer appears; full Electron+Engine quit and keyless relaunch restores same UUID and answer; one model call |
| Lost ACK after admission | Test host drops actual Engine submit response and pauses snapshots; original normalized draft/UUID remains on disk/UI; quit/reopen reconciles; same-ID bridge retry yields one turn and one answer/model call |
| Absent admission | Test host fails before worker submit; relaunch restores original payload; UI Retry admission uses original UUID; one committed turn/model call |
| Failure/disconnect | Actual provider 401 becomes safe visible failure; gracefully terminated Engine produces disconnected state and disables sending; unsent draft remains |
| Interrupted model work | Held provider yields real admitted/pending state, never a fake answer; Shift+Enter/Enter paths; full quit/reopen resumes same turn and commits answer; two provider calls are expected for interrupted work |
| Workspace keyboard/theme/size | Real nativeTheme light/dark checked in the renderer after clearing automation's default override; BrowserWindow 900×700 and 760×560; focus/tab, selection/editing, Enter/Shift+Enter and synthetic composition/229 guards |
| Workspace reading/safety | Long multiline real persisted turns, visible fixed composer, independent scroll and preserved position during durable updates; Latest messages; HTML-like provider output rendered as text |
| Workspace accessibility media | Forced-color / reduced-motion media emulated in actual Electron; visible 2px focus outline; not native OS accessibility certification |
| Granted Workspace/private IPC | Real model-issued read through utilityProcess returns the synthetic file fact; native no-Origin HTTP remains unavailable; keyless private-IPC restart retains the same request/history |
| Cleanup (app close, native window close, main SIGTERM) | Main, renderer, GPU/network and Engine PIDs exit; Engine ownership lock disappears before relaunch; fixture server closes and isolated data is removed |

The fault flags are compiled into `main-e2e.js` only. The production `main.js` excludes them and preload never exposes a fault operation. Screenshot/trace fixtures contain only public synthetic prompts, a fake offline key and isolated temporary paths. The fixture launches from temporary cwd with an allowlisted environment, so it cannot load the developer's root `.env`.

Use accessible role/name locators and observable conditions; no fixed sleeps or test retries hide failures. Ordinary unsent drafts are not persisted across quit; ambiguous submissions are persisted and reconciled. No automatic stale-lock deletion occurs.

## CI and artifacts

For repository documentation validation use `node scripts/check-docs.mjs` or
`pnpm run docs`. Do not use `pnpm docs`, which can open the npm package page
in the host browser. Generated E2E report Markdown is excluded from the source
documentation checker.

Under [ADR-0009](DECISIONS/0009-local-verification-gates.md), complete local verification and `pnpm e2e:isolated` on the exact PR head are mandatory. The controller retains SHA/diff-bound logs, screenshots, traces and reports locally and supplies them to a fresh independent Reviewer. Missing or failed local proof blocks merging. Both GitHub Actions workflows are `workflow_dispatch`-only; missing/pending/failed optional Actions, including artifact-storage/upload failures, do not trigger product-code rework or replace local evidence. Actual GitHub server-required checks or distinct-user approvals still bind ordinary merges.

The manually dispatched `desktop-e2e` job installs the pinned Electron binary and runs `xvfb-run -a pnpm e2e:desktop` on `ubuntu-latest`. It is an optional second environment, not the autonomous feature gate. Its bounded 30-minute job budget includes dependency setup, the complete suite, cleanup and artifact export. A passing Playwright summary alone does not make a cancelled or timed-out job successful. `verify` retains frozen install/typecheck/test/smoke/build/bundle/docs gates. The optional hosted artifact `electron-desktop-e2e` uploads `test-results/` and `playwright-report/` even on failure, with seven-day retention. Foundation run/job links are in [Issue #13 evidence](evidence/issue-13/README.md); preview evidence and current run/job links are in [Issue #15 evidence](evidence/issue-15/README.md) and its Draft PR.

Each fixture captures screenshots and context traces before close, plus runtime and whole process-tree metrics JSON. HTML report: `playwright-report/desktop/index.html`; machine-readable report: `test-results/desktop-report.json`. Inspect with:

```sh
pnpm exec playwright show-report playwright-report/desktop
pnpm exec playwright show-trace <test-results/desktop/.../trace-1.zip>
```

Only upload traces from the isolated offline fixture. User sessions, real secrets, SQLite stores and private prompts must not be included.

## Limits and measurement

Linux Electron under Docker/Xvfb does not certify native macOS focus, IME, accessibility, clipboard/platform integration, packaging or notarization. Historical macOS GUI evidence does not certify this isolated runner. DOM fill or key input does not prove native candidate-popup placement or commit behavior. Separate OS GUI/manual verification is required for native IME, screen readers, arbitrary OS dialogs, Windows and distribution.

1k/10k transcript scrolling, long-list responsiveness, installer/ASAR/signing/notarization and automatic worker restart are follow-ups. No framework speed or model-quality claim is made. Startup and process-tree memory attachments are readiness observations under Playwright, not cold-start/idle budgets; [EVALS](EVALS.md) defines the methodology.

Official references: [Playwright Electron API](https://playwright.dev/docs/api/class-electron), [Electron security](https://www.electronjs.org/docs/latest/tutorial/security/), [utilityProcess](https://www.electronjs.org/docs/latest/api/utility-process).

## Issue #21 multi-conversation scenarios

`tests/desktop/conversations.spec.ts` initially added five actual-Electron scenarios: held A while B works with independent drafts, rename/archive/restore and full restart; lost A ACK while B submits; two absent admissions plus graceful Engine disconnect, navigation and same-ID retries after restart; a real pre-change SQLite/single-journal upgrade including keyless history; and tools in a newly created authorized conversation with no root transcript leakage. All original eleven scenarios remain. Bridge allowlist expectations explicitly include the new narrow management/selection methods; unknown IDs and malformed updates reject. Main selection is stored separately, so a read of another conversation never changes the selected UUID.

Synthetic screenshots/traces and exact local/hosted results are recorded in [Issue #21 evidence](evidence/issue-21/README.md). The same offline suite runs on hosted Linux via Xvfb. No browser-only substitute or external provider key is used.


## PR #22 review regressions

Five additional real Electron scenarios use the unchanged native Harness/SQLite and offline provider:

- Precreate A/B, drop A's ACK, select/load/send B and observe its committed answer while A's actual `submitMessage` promise remains unresolved. Assert persisted selection and exact A journal input, then restart and verify one committed turn per conversation and two total model calls.
- Seed 64 valid pending inputs for 64 real native conversations, select a 65th, reject through both UI and bridge without worker admission, verify an editable unsent draft and truthful warning, compare journal bytes unchanged, restart and inspect all 64 original inputs, then retry one original at capacity and verify its identity/answer and 63 untouched entries.
- Corrupt only selection preferences, read actual legacy committed history, visibly warn, navigate/create in-memory, preserve the corrupt bytes and deterministically fall back again on restart.
- Submit A/B concurrently with pre-admission faults; verify both normalized inputs, reject same-conversation replacement, restart and concurrently retry both original identities without duplicate turns or cross-history leakage.
- Force an actual temporary-file write failure after retaining A; B remains an uncertain failure rather than a definite-capacity rejection, committed journal bytes remain unchanged, main fails journal access closed, and keyless restart recovers A from disk.

No existing assertions are weakened; retries remain zero. Filesystem fault coverage does not simulate kernel/power loss or prove fsync durability.


## P1-002D integrated memory scenarios

`tests/desktop/memory.spec.ts` adds six actual-Electron scenarios using the same real utilityProcess, Pi Durable 1.2.0 Harness/ToolTasks and SQLite. The offline provider emits genuine memory function calls; it derives the final answer from the native tool result rather than returning a hard-coded memory answer. The lifecycle scenario saves a project decision through the UI in A, recalls it in independent B, checks provider messages for absence of A's transcript and absence of memory before retrieval, and inspects terminal native `pi.tool` tasks after shutdown. It fully restarts, reads in another conversation, edits/rechecks revision and future recall, confirms deletion, tests both search/read absence, restarts keyless and verifies sticky HTTP rejection.

Additional scenarios cover keyless global Chinese/HTML-like text and verified B provenance after mounted selection switching; concurrent stale revision and retained draft/latest recovery; focus/Escape/composition guards, forced colors/reduced motion and 760×560 / 900×700; lost memory ACK and definitely unexecuted-but-ambiguous writes with original-request retry; and management while a model request/admission ACK is held with authorized workspace tools. Fault controls compile only into the separate E2E host. A sixth scenario verifies that opening/returning from memory preserves the existing transcript reading position and unsent draft. Existing 21 desktop scenarios are retained.

Default `pnpm test` now includes nested store, native extension, renderer component/model suites as well as existing Engine/contracts/lifecycle suites. Dedicated Engine tests reject HTTP before pending memory-bearing work resumes, after deletion/restart, for stale supplied-Agent state and for memory gained after listener startup; corrupt state and fabricated provenance fail closed. Existing native replay/provider-failure/workspace-denial coverage remains. Exact results and hosted CI links are in [integration evidence](evidence/issue-27/README.md). Native OS IME/screen-reader/Windows and forensic deletion remain unclaimed.


## P1-003D automatic-memory scenarios

`tests/desktop/automatic-memory.spec.ts` adds three actual Electron cases to the existing 27. The offline provider distinguishes real extraction requests from chat/tool requests; it can hold only extraction while normal chat finishes. Tests use no manual Save to create the first automatic record. They inspect private committed records and read-only native SQLite task records, with observable polling and zero test retries:

- Exact frozen Wivyn project statement -> visible completed native answer while extraction is held -> release -> automatic source/hash/authority -> independent B native memory ToolTask recall without copied A input -> full app restart -> repeat dedupe -> UI user edit changing scope/category -> original identity protection -> UI deletion -> restart, empty native recall and suppressed replay.
- OFF during held extraction -> no resulting write -> disabled-period completed turn -> keyless restart -> persisted OFF -> ON -> no old processing -> future turn learns.
- English then Chinese explicit completed corrections of a global decision -> same ID and increasing revisions/latest evidence -> hypothetical skipped -> UI edit locks authority -> further automatic correction cannot overwrite -> UI delete and explicit manual re-add.

All original workspace/security/journal/recovery/keyboard/layout assertions remain. The bridge allowlist expectation now explicitly includes only the additional automaticMemory object. Provider disclosure assertions and native read-tool record expectations evolve to the canonical v2 authority/source projection rather than retaining obsolete manual-only copy.

Default `pnpm test` additionally runs connected `automatic-integration.test.ts`: real background first-write vs HTTP snapshot/admission races and sticky deletion/reopen; HTTP/legacy provenance; concurrent completions/dedupe; bilingual correction and manual re-add; provider-dispatch recovery; committed-before-scheduling recovery; invalid evidence; HTTP mode; and 37 real inputs sharing answers across a 32-match request page and 32-task capacity pause. Existing A/B/C tests retain phase/checkpoint/final-commit rollback, timeout/attempt/corrupt-policy/capacity and suppression coverage. Full-phase crash checkpoints are primarily tested at B's injected transactional port; do not mistake those tests for repeated full Electron crash injection at every instruction boundary.

Local and hosted command results, screenshots/traces and exact scope are recorded in [P1-003D evidence](evidence/p1-003d/README.md). CI retains `xvfb-run -a pnpm e2e:desktop`; no browser-only replacement or real provider credentials.


## P1-004D capability integration

`tests/desktop/capabilities.spec.ts` adds nine real Electron journeys with actual utilityProcess, Pi Durable 1.2.0, SQLite and the deterministic offline streaming/function-call provider. Default `pnpm test` now discovers all Actions/Skills/Activity Engine and renderer tests, including connected `capabilities-integration.test.ts`.

- Actions: native proposal/exact preview/create/replace/deny, changed target and revoked grant, unavailable model approval tool, lost decision reply with applied-state reconciliation and inode-preserving restart.
- Recovery: valid native executing intent with no published effect, seeded only after real shutdown, becomes terminal uncertain on reopen; expired proposal fails stale. This tests the real startup path against an explicit durable checkpoint, not OS power-loss injection.
- Skills: discovery/default OFF, owner enablement, model-driven native list/read, persisted ON/OFF, replacement invalidation, inert malicious prose and absent shell/write authority. A Skills-only private transcript is disabled, its root removed, and actual HTTP startup must reject before listening.
- Activity: real held SSE partial output, authoritative final replacement, reload/reattach, switching without cancellation, intentionally dropped genuine private frame leading to a new attachment, interrupted generation/full restart, real native tool running/completed projections and payload privacy.

Lost decision ACK and dropped frame hooks compile only into the separate E2E host. A bounded test-host observer retains validated projected events for assertions; it does not fabricate execution. Production preload exposes neither hooks nor raw runtime data. Existing status/history locators are scoped to their original connection/transcript regions so added Activity status/list items do not change their assertions. All previous memory, conversation, recovery, security, keyboard/media/layout and lifecycle scenarios remain.

Exact command results and retained synthetic screenshots/traces/logs are in [P1-004D evidence](evidence/p1-004d/README.md). Use only `pnpm e2e:isolated` for unattended macOS execution. Native OS accessibility/IME, Windows, packaged release, kernel/power loss and hostile-filesystem races remain unverified. Native module tests additionally cover publication interruption/reconciliation, unsafe ToolTask replay, mailbox overflow, native watch replacement and reducer malformed/gap cases; they are distinguished from Electron journeys.


## P1-005D connected execution scenarios

`tests/desktop/execution.spec.ts` uses actual Electron/utilityProcess, the single native Harness/SQLite, fake SSE model, synthetic MCP stdio server and test-only offline search/HTML transports. The production worker has no fixture selector; `desktop-e2e.js` is separately compiled only by `build:e2e`, and only test Main can select it. Production bundle checks reject the selector/path.

Scenarios cover default-disabled Web, explicit configured access, native citation/source metadata, private-target and redirect refusal, persisted revocation and HTTP rejection after config removal; manual MCP server/tool consent, explicit connection, real approved read, unauthorized/changed tool refusal, explicit environment boundary, disconnect/restart without reconnect and sticky HTTP privacy; hidden task create/duplicate/switch, full Electron quit/recover, provider-unavailable/cancel; and the combined native Web/MCP research → committed report → exact owner Action approval → verified synthetic file. Interrupted ambiguous MCP task execution additionally reopens as attention without reconnect/repetition. Existing Memory/Skills/Actions/Activity/conversation/keyboard/IME/security regressions remain.

Connected Engine tests separately verify live permission revocation blocks later Action dispatch, pending native execute-phase quarantine before any other recovery, safe simultaneous chat/task Activity, optional missing executables, and first-task vs HTTP snapshot/admission races. These tests complement the real-window journeys; standalone module passes alone are not integration evidence. [P1-005D evidence](evidence/p1-005d/README.md) records exact attempts/results, screenshots/traces/logs and remaining limits. Unattended macOS execution continues to use only `pnpm e2e:isolated` under Docker/Linux/Xvfb.


## P1-006D mounted acceptance

`tests/desktop/proactive.spec.ts` uses the actual built Electron host, utilityProcess, single Harness/SQLite and mounted React views. Deterministic loopback SSE emits `propose_routine`; only real owner UI confirmation permits execution. Tests reopen original previews and Inbox, stage normal journaled follow-up, and destroy/recreate every Renderer while the same Engine delivers results. The resident test explicitly opts into a test-only simulated tray; it does not claim a macOS tray or OS sleep/notification permission test. Production builds reject that selector through the bundle regression check.

Run unattended macOS verification only with `pnpm e2e:isolated`. The host exports unique screenshots/traces/JSON/HTML reports. The new fixture follows replacement windows only after its old page is closed; an untrusted extra window must never replace the owning test page. Desired-state checkboxes wait for authoritative asynchronous replies; tests click then assert checked state rather than assuming an immediate optimistic state. [P1-006D evidence](evidence/p1-006d/README.md) indexes retained artifacts and exact results.


### PR #72 review regressions

The proactive suite additionally operates the mounted manual-task review through
current-grant revocation and authoritative absence, then cancel/edit/fresh review;
a test-only lost committed admission ACK retains the original task identity across
panel remount and executes only once on retry. Cross-conversation attention uses
17 earlier native completions to place its destination beyond the first task page,
archives that destination and opens it by exact binding from the global Inbox.
A synthetic notification click passes through Main's real notification adapter
and Engine reauthorization, recreates the Renderer on the same Engine, and opens
the same task without approval/execution. Both navigation paths assert that the
selected task text is in the actual viewport, ahead of history pages. Tray and notification handles in that
journey are explicitly simulated; OS permission/delivery remain uncertified.
[Exact commands and artifacts](evidence/p1-006d/review-72/README.md).

## Issue #103 exact Action destinations

`tests/desktop/action-destinations.spec.ts` authors four genuine native journeys:
saved Inbox → exact B proposal with A selected, both task-entry-point recorded
references, and approved-but-unstarted recovery using the existing stopped-Engine
checkpoint. They assert explicit exact decisions, durable previews/outcomes after
complete Electron/Engine restart, unrelated files, provider/Inbox-state invariants,
ordinary chat/Find/filter/pin/reader preservation, keyboard/media and disconnect.
`action-destination-races.spec.ts` separately mounts production components with
held public ports for generation/uncertainty/focus ordering; that supplemental
journey does not prove native persistence. Both use unchanged default discovery
and the existing shared fixture. These five cases are authored but unrun in the
coding container; complete isolated exact-head execution and fresh independent
Review remain mandatory. See [the A1–A6 map](evidence/issue-103/README.md).


Issue #103 Review adds three supplemental held-port journeys in
`tests/desktop/action-navigation.spec.ts`, mounting the production panel, shared
root navigation hook and exact review. They cover notification authorization
superseded by a direct result reference, held keyboard Open/Back/Escape, failed
lookup fallback and deliberate focus movement/blur. Both genuine recorded-
reference journeys now approve their named Action before complete shutdown and
check its applied outcome, unchanged file identity/unrelated state and zero
new decision/resume requests after keyless reopening. Existing approved-unstarted
Inbox recovery remains. These eight feature cases are authored; corrected-source
actual Electron and fresh independent Review remain pending_host/unrun in Coding.
See the [Review correction record](evidence/issue-103/README.md#independent-review-saved-navigation-source-focus-and-resolved-reference-restart).


Issue #103 additionally authors two controlled mounted cases in
`tests/desktop/task-result-navigation.spec.ts`. They hold saved T1 detail, open
and search/scroll T2, inspect T2's Action, then release T1 with successful/failing
old-result backends. Assertions require zero superseded T1 result reads, stable
exact review and Back preserving T2's report, Find, reader and launcher focus,
plus zero effects and intentional new saved-target navigation. These supplement
the genuine native/restart cases; ten feature cases are authored and remain
pending_host/unrun in Coding. See the
[result-lifetime correction](evidence/issue-103/README.md#independent-review-saved-task-result-opening-lifetime).


Issue #103 adds two supplemental cases in
`tests/desktop/saved-result-notification.spec.ts`. Each holds old saved-result
notification authorization at item and final-result lookup while T2 is explicitly
selected/searched/scrolled, then offers successful or failing downstream T1 reads.
Assertions require no superseded target or source read, preserved T2 report/Find/
reader/launcher/focus before its Action, exact T2 review/Back, zero effects and
later genuine saved navigation. Twelve feature Electron cases are authored;
corrected-source execution and fresh Review remain pending_host/unrun in Coding.
See the [parent handoff record](evidence/issue-103/README.md#independent-review-parent-saved-result-authorization-lifetime).


Issue #103 adds two supplemental mounted cases in
`tests/desktop/repeated-saved-result.spec.ts`: saved T1, explicit searched/scrolled
T2, genuine later notification for original T1, then fresh T1 result/recorded Action
or safe unavailability. They also require poll-stable T2 before new navigation,
the same draft input/value, unchanged ordinary selection and zero effects.
Fourteen feature Electron cases are authored; all remain pending_host/unrun in
Coding, including these two. See the
[repeated-navigation evidence](evidence/issue-103/README.md#independent-review-repeated-saved-task-navigation).


Issue #103 supplied full validation at `81f537a02ad724e84f028b839c8adad0beee830d`
finished 150/153 Electron cases. Rework affects the three reported failed files:
`action-destination-races.spec.ts` now keyboard-activates the intentionally guarded
offline Refresh and requires zero extra reads/writes; `inbox-unread.spec.ts` and
`result-find.spec.ts` retain their native Engine-disconnect assertions and add
same-query-element, focus/value and reader-offset preservation checks. The latter
two detect the corrected parent suspension of selected reads without clearing
confirmed content. Corrected-source execution remains pending_host/unrun in
Coding. The host first reruns those files, then the complete suite at the same
head and fresh independent Review. See the
[supplied failures and current evidence](evidence/issue-103/README.md#supplied-electron-failures-disconnected-inbox-retention-and-guarded-refresh).

## Issue #105 committed-report follow-up

`tests/desktop/result-staging.spec.ts` authors four genuine native journeys for
Skills & actions: exact selected-chat staging and separate Send; saved B report
into selected A with real absent-admission/full-process-restart recovery; length
refusal parity in Skills/Tasks/Inbox across compact sizes/themes/media; and held
in-flight/retained refusal with journal identity/Find preservation and real Engine
disconnect. Test-local counters observe existing private handlers and preserve
their validation/authority. The held completion uses the existing before-admission
fault seam without a production or trusted fixture change.

`result-staging-races.spec.ts` separately authors two supplemental mounted
production TaskWorkspace cases with held public reads across replacement,
selection, close/remount and disconnect/reconnect. They check zero obsolete
staging, newer-view/Find/reader/focus preservation and explicit current-report
activation. These are ordering/presentation evidence, not native journal/restart
proof. All six cases remain pending_host/unrun in Coding; only typecheck and
embedded JSX compilation were available. Full exact-head isolated execution and
fresh independent Review remain mandatory. See the
[acceptance/evidence record](evidence/issue-105/README.md).

Issue #105 Review adds four genuine native journeys to `result-staging.spec.ts`:
ordinary Skills, saved B report with A selected in Skills, proactive Tasks, and
Inbox while an ordinary admission is retained. Each records the exact report,
Find query/occurrence/reader offset, uses Enter/Space for ordinary Back and reopening,
and asserts restoration **without any tab/item/history reselection or report
reload**. Test-local observers retain the real IPC handlers and require zero new
item/result reads, stage/send/mutation/provider effects and unchanged ordinary
message/admission/journal identity. The original report remains retrievable after
complete process restart; presentation memory remains window-only.

`result-find.spec.ts` now expects the same selected Inbox report's Find state to
survive tab remount; fresh explicit report/item selection and complete Renderer
restart still start a fresh Find. These changed files are the focused host targets;
the COMPLETE isolated suite and fresh independent Review remain mandatory. The
new cases are authored and typechecked, but actual Electron is pending_host/unrun
in Coding. See the [Review correction record](evidence/issue-105/README.md#independent-review-ordinary-back-report-and-find-preservation).

Issue #105 additionally authors two native mounted regressions in
`result-staging.spec.ts` for accepted saved B/T1 → explicit B/T2 in Skills → Back →
new accepted B/T1 → Skills. Both keep ordinary A selected, prove plain Back first
preserves T2 Find/reading, and then require a fresh T1 read with no cached T2 shown.
A test-local wrapper holds the existing validated Main result handler's reply for
success/failure; it preserves the real Engine/Harness/SQLite and trusted fixture.
Success displays exact T1 with fresh Find; failure stays unavailable, with no T2
fallback. Owner-moved focus, ordinary draft/pending payload/journal identity and
zero automatic stage/send/mutation/provider effects are asserted. The cases are
authored/typechecked but pending_host/unrun in Coding; they do not replace the
COMPLETE final isolated suite and fresh independent Review. See the
[repeated Skills destination evidence](evidence/issue-105/README.md#independent-review-repeated-saved-target-handoff-into-skills).

Issue #105's committed-only Result Find case now distinguishes the retained
completed report from a newly failed task. Its initial held/provisional assertions
still require no result/Find before completion, and the failed row still has no
result control. After Tasks → Inbox → Tasks and a distinct failed task, it verifies
the Engine's exact failed binding has resultId=null and answer=null while the
viewer remains bound to the original completed result/task, with unchanged text,
Find query/occurrence and query element. It also rereads the original authoritative
report. This aligns the existing mandatory regression with window presentation
restoration; no product or harness behavior changes. The focused host target is
`tests/desktop/result-find.spec.ts`, followed by the COMPLETE final isolated suite
and fresh independent Review. Actual Electron remains pending_host/unrun in Coding.

Issue #105's supplied complete host run at
`770bf7f3a102bd0f41eed0872e768721ea862cff` reports 162/165 passing Electron cases.
The three failures are mapped to scoped report-refusal assertions and initial
exact-result Inbox delivery readiness in the
[correction record](evidence/issue-105/README.md#host-validation-report-alert-and-inbox-delivery-setup).
Prior failing files are `result-staging-races.spec.ts` and `result-staging.spec.ts`.
Their corrected source is typechecked, with supplemental default-discovered
ordering/selector diagnostics; corrected actual Electron remains pending_host/unrun.
Back preservation still requires zero reload/reselection in its reopen loop.

## Issue #107 saved routine-run destinations

`routine-runs.spec.ts` adds three genuine native Electron journeys for exact
scheduled/run-now task inspection, historical revisions, archived/later-page B
work while A stays selected, authoritative reports and failed/cancelled/open/closed
attention, no-task runs, source draft/preview return, full process keyless reopen,
ordinary admission custody, keyboard/media/layout and disconnect. Test-local
observers delegate to the real private handlers and compare mutation/provider
baselines only after setup/terminal work.

`routine-run-races.spec.ts` adds four supplemental mounted production-component
cases holding parent/detail/result public reads, distinct newer task/report/Action
selections and Back. They check same-node routine editor/page/filter/occurrence
continuation, repeated original navigation, safe mismatched result, poll-stable
Find/reading/focus and no navigation mutations. These synthetic ports supplement
the native journeys and do not establish restart/runtime authority. All seven
cases are authored/typechecked but pending_host/unrun in Coding; the complete
same-head isolated suite and fresh independent Review remain mandatory. See
[the current evidence map](evidence/issue-107/README.md).

Issue #107's supplied full host attempt at
`fa4bbbfbff63329b76241c5a968379c37e2643b1` passed 171/172 cases. Its
compact routine-run journey focused the return button outside the viewport.
The original viewport assertion is preserved; the journey additionally checks a
scrolled source, unchanged outer-page scroll and visible returned launcher.
Supplemental routine race cases now use compact long-content sources and require
visible entry/return plus poll-stable panel reading. New default-discovered
production-layout/geometry diagnostics detect the prior preventScroll-only gap.
The [correction record](evidence/issue-107/README.md#host-electron-failure-focused-return-control-outside-the-viewport)
separates supplied failed-head results, actual offline checks and pending_host/unrun
corrected Electron. The host first reruns `routine-runs.spec.ts`, then the
COMPLETE same-head isolated suite and fresh independent Review.


Issue #107's latest supplied host run at
`7fc708620cb77b5d1f99a618cbe014dca8b6b9f1` passes the three focused
routine-run journeys and all seven native/supplemental routine-run cases in the
full attempt. That COMPLETE attempt reports 171/172 passed: the sole failure is
`result-staging.spec.ts`'s length-refusal Inbox baseline, sampled before normal
result delivery. Shared spec setup now awaits exact result/task/conversation
delivery before callers take no-effect baselines. The final whole-page comparison
and mutation/provider assertions remain unchanged. Default-discovered controlled
ordering regressions reproduce empty/unrelated baseline races; they do not execute
Electron. The current host-first target is `result-staging.spec.ts`, then the
COMPLETE same-head isolated suite and fresh independent Review. Corrected Electron
remains pending_host/unrun in Coding. See the [current correction and command map](evidence/issue-107/README.md#current-validation-settle-delivery-before-staging-baselines).


Issue #107's next supplied host run at
`8f91fb2498c971a7605daa5d207b0bc80cafa5e3` passes all ten staging
journeys in focused and full execution and all seven routine-run journeys. The
COMPLETE attempt is still 171/172 with an additional worker teardown error: the
A lost-ACK/B independent commit/recovery case in `conversations.spec.ts` times
out during desktop teardown. The journey now names its first and final graceful
Quits explicitly, with final Quit inside the test body. Both use the original
shared stop/cleanup procedure and unchanged assertions/timeouts; no failure is
bypassed. A new native Harness/SQLite regression checks two configured close/reopen
cycles, lock release, retained journal, exact answers and no replay under a withheld
client ACK. Its local pass does not reproduce or resolve Electron teardown.
Host-first validation now targets `conversations.spec.ts`, then the COMPLETE
same-head suite and fresh independent Review. Host traces and corrected Electron
execution remain unavailable in Coding. See the [current diagnostic record](evidence/issue-107/README.md#current-validation-conversation-recovery-teardown-diagnostic).

## Issue #111 expired routine review

`routine-expired.spec.ts` authors two genuine journeys for saved expired first-time
Inbox review after complete quit/reopen, fresh editing/preview, separate confirmation,
explicit native Run now, committed task/result and keyless recovery. It also checks
read/hidden decisions, original immutable preview/old-confirmation refusal,
selected A while B owns work, retained ordinary draft, cancellation, concurrent
confirmation refusal and compact keyboard/media focus. The spec-owned
`routine-expiry-setup.ts` verifies Engine lock release before opening a temporary
Harness and persisting an empty-capability proposal with the existing service
clock seam; production reopen determines expiry and performs normal delivery.
The connected default native regression executes this helper against installed APIs.

`routine-expired-races.spec.ts` authors fourteen supplemental mounted production-panel
cases for held exact reads, authoritative absence versus unavailable/existing/
wrong bindings, superseding navigation/disconnect/unmount, deliberate focus and
blur, enabled editor focus, and frozen unknown-operation retry through remount.
Four cases specifically hold a replacement mutation through newer saved success/
refusal and then reject it definitely or ambiguously, checking destination error,
preview, focus and exact pending payload ownership. Two further cases hold an
explicit proposal refresh through newer saved success/refusal, reject the old
page and require unchanged destination error/preview and owner focus.
These ports are ordering/focus diagnostics, not native expiry or execution evidence.
Both new files, existing repair/run/navigation/admission coverage, the COMPLETE
same-head isolated suite and fresh independent Review remain host validation work.
Actual Electron is pending_host/unrun in Coding; [the acceptance map](evidence/issue-111/README.md)
records executed offline checks and pending gates. No trusted fixture, runner,
timeout, retry or sandbox input is changed.


The supplied #111 full run at `0d7707829cff390dded710fda5fe3d354a2d2745`
passed all sixteen expired-review cases but finished 204/206 overall. Two existing
`action-navigation.spec.ts` journeys expected obsolete generic operation copy.
Their failed-read assertions now require the exact specific safe Inbox alert;
keyboard/Back/Escape, fallback/owner-moved focus, privacy and zero-effect checks
remain. Three default-discovered diagnostics reproduce and detect the mismatch
without Electron. The host-first file is `action-navigation.spec.ts`, followed by
the COMPLETE corrected-head isolated suite and fresh independent Review. Corrected
actual Electron remains pending_host/unrun; [the evidence record](evidence/issue-111/README.md#supplied-full-electron-validation-saved-navigation-alert-assertions)
distinguishes the supplied failed-head run and local offline results.

## Issue #113 exact routine allowances

`routine-allowance.spec.ts` adds two genuine native journeys for confirmed modification
and pending revision: retained invalid text, field-associated errors, mouse/Enter/form
review refusal with zero proposal calls, keyboard correction, compact light/dark/media,
cancellation, remount, fresh preview, separate confirmation, native selected Web or
zero-tool refusal, and complete keyless Electron/Engine restart with exact task/result
and accounting. Invalid mouse attempts use forced pointer clicks past Playwright's
`aria-disabled` actionability wait to exercise the production handler. The existing
expired-first-review journey now edits allowance in its delivered copied definition.
Extended `routine-repair-races.spec.ts` cases use held public ports for reordered
discovery, retained raw strings, refusal and original immutable retry through remount;
those remain supplemental presentation evidence. All actual Electron execution and
the COMPLETE same-head suite/fresh independent Review are pending_host/unrun in Coding.
[The A1–A6 evidence map](evidence/issue-113/README.md) records actual offline results.

The supplied #113 host run at `bc01a9b9c8641731f3e676569c541c58e34a2a29`
passed 208/209 cases, including the allowance/repair/expired journeys above. The sole
failure was Result Find's ordinary absent-admission setup immediately after Back.
That journey now observes the shell's scheduled launcher-focus return and panel
removal before keyboard typing. Its original admission-alert, exact journal,
Result Find, complete restart, same-ID retry and provider checks remain, with added
single-input/message/source and absent-history assertions. A default-discovered
production-callback/spec-setup diagnostic detects the ordering gap; corrected actual
Electron remains pending_host/unrun. The host first reruns `result-find.spec.ts`,
then the COMPLETE same-head suite and fresh independent Review. See the
[scoped reproduction and evidence](evidence/issue-113/README.md#supplied-electron-failure-ordinary-admission-setup-after-back).

## Issue #115 Run now receipt and exact task handoff

`run-receipt.spec.ts` authors two genuine native Electron journeys. Spec-owned
`routine-run-setup.ts` opens a temporary stopped-Engine Harness, creates 32 valid
expired run-now occurrences through production service operations/clock seam,
and closes it before Desktop starts. The 33rd request is initiated through the
actual UI and executes through Main/preload/utilityProcess/Harness/SQLite. The
journey checks independent acknowledgement, explicit v13 refresh, exact archived B
task/result with ordinary A selected, editor raw text/Back focus, full quit/keyless
reopen and explicit saved-history pagination to identical public result IDs with
zero extra terminal provider sends. The second covers paused/taskless requests,
strict Main/preload arguments, compact sizes, keyboard/composition, themes/media
and truthful disconnected last-confirmed content.

`run-receipt-races.spec.ts` separately authors two supplemental mounted production
panel journeys with held public ports for unknown/malformed acknowledgements,
original immutable retry across remount/off-page revision changes, shared execution
ownership, stale status success/failure/navigation/disconnect and deliberate focus.
These controlled ports do not prove native persistence. Both specs are typechecked;
actual execution and the COMPLETE same-head isolated suite/fresh independent Review
remain pending_host/unrun in Coding. [Evidence and available offline results](evidence/issue-115/README.md).

The supplied #115 host run at `99b07eff1598c619f607b36a3af8ee42db509291`
completed 212/213 cases. The native 33rd-run receipt case failed at its mutation
counter because TaskWorkspace's existing read-only custody discovery shares the
`task_confirmation` channel with mutations. The spec observer now records custody
operations individually, preserves original forwarding and counts only confirm,
retry, acknowledge and release as mutations. All prior assertions remain, with
additional observed-discovery and keyless-restart zero-mutation checks. Two new
default-discovered diagnostics execute the actual observer, reproducing the old
failure and checking production recovery reads plus every mutation. These are
controlled-port evidence; corrected actual Electron is pending_host/unrun. The
host first reruns `run-receipt.spec.ts`, then the COMPLETE same-head suite and fresh
independent Review. See [the supplied failure and rework record](evidence/issue-115/README.md#supplied-host-failure-custody-discovery-counted-as-a-mutation).

## Issue #117 retained routine edits after revision conflict

`routine-revision.spec.ts` authors two genuine native journeys using unchanged
shared fixtures: Modify → edit → Pause → definite Review conflict → exact saved
inspection/cancel/remount → explicit adoption retaining invalid text → correction →
fresh Review → separate confirmation → real Web execution → delivered requested-run
task/result inspection → complete keyless Electron/Engine reopen. Prior admitted
work and ordinary A selection/draft while B owns the routine retain their identity.
The keyboard case covers both compact sizes, themes/media, visible enabled focus,
a second lifecycle conflict and disconnect refusal.

`routine-revision-races.spec.ts` authors three supplemental production-panel mounts
with held public ports for stale success/failure through edits/navigation/remount/
disconnect, wrong binding, owner-moved focus/blur and immutable original unknown
proposal retry. These are ordering/presentation cases, not native execution proof.
Both files are default-discovered and typechecked; actual Electron and the COMPLETE
same-head isolated suite/fresh independent Review remain pending_host/unrun in
Coding. [A1–A6 and actual command evidence](evidence/issue-117/README.md) records
local native checks and remaining host validation. No trusted harness input changes.

Issue #117 Review adds two supplemental cases that directly blur the still-mounted
Inspect control while a successful/failing exact read is held, without focusing an
intermediate destination. They require body focus and unchanged panel/outer scroll
after completion, preserve intentional cancellation/adoption focus and count zero
new mutations/provider calls. The native keyboard disconnect case requires the
inspected candidate/adoption action to disappear, Inspect to disable and all editor
values/expected revision to remain unchanged. These match production fail-closed
invalidation. Seven feature cases are authored across the two files; corrected
actual Electron and COMPLETE final validation/Review remain pending_host/unrun.
See the [independent Review correction record](evidence/issue-117/README.md#independent-review-direct-inspection-blur-and-disconnect-expectations).
