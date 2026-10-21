# Issue #115: acknowledged Run now → exact occurrence → saved task

This slice retains the exact acknowledged Run now independently of routine and
occurrence pages, explicitly refreshes its status through private v13, and opens
its existing authoritative TaskWorkspace. Reservation, original acknowledgement,
last-confirmed scheduling status and committed task outcome remain separate.
Existing selected chat, routine editor/raw allowance, immutable mutation custody,
attention, Action and report follow-up retain their owners. Full Renderer loss
clears the ephemeral receipt; saved history retains durable occurrence/task/result.
Implementation readiness is not Issue acceptance or milestone completion.

The initial coding assignment had no prior review or failed Electron files. Before editing,
the source showed the dynamic operation call discarding Run now's occurrence,
followed by a first-page refresh. The detecting default-discovered wiring regression
failed 0/1 against that source. New controller/native tests additionally establish
that off-page receipts need no array membership and a genuine 33rd occurrence is
absent from the initial 32-entry history but addressable by exact identity.

## Acceptance mapping

| Criterion | Connected implementation and regressions | Remaining proof |
| --- | --- | --- |
| A1 | Production Run now captures frozen routine/source/revision/request closure and validates the occurrence. `run-receipt.ts` and `RunReceipt` retain acknowledgement without changing history. Controller/static tests, genuine 33rd-native regression and UI-authored active/paused journeys. | Actual Electron pending_host/unrun. |
| A2 | Strict v13 Contracts, Main/preload full-envelope validation, worker service/drain, directly keyed native read with current registry/native/ledger authorization. Contract tests; bundled production preload/Main-handler tests; connected native MessagePort read-count/zero-commit/provider tests; taskless/corrupt/forked/owned-source tests. Success uses five reads and one handle; ceiling 8+1, bytes 4096 each. | Actual utilityProcess/Main window execution pending_host/unrun. |
| A3 | Validated confirmed task binding opens existing TaskWorkspace with a fresh accepted-navigation token; original source stays mounted/inert, existing Back/focus/reveal retained. Taskless/error/disconnected status guards Open. Existing native routine/task/result coverage and authored real archived-B/A-selected journey. | Actual Open/Back/attention/Action UI and full regression evidence pending_host/unrun. |
| A4 | Existing shared mutation execution token serializes original immutable retries across remount. Receipt settlement is session-owned; separate status generations/navigation/connection/mount fences reject old outcomes. Original ACK retry does not downgrade newer status. Controller tests plus authored held-port unknown/mismatched retry and focus journeys. | Mounted Electron race/focus execution pending_host/unrun. |
| A5 | Spec-owned stopped-Engine Harness prepares 32 valid production-service expired occurrences and closes before Desktop. Connected native test executes a genuine 33rd task, exact result, historical revision/end/archive and keyless reopen/history pagination with unchanged IDs/no terminal sends. Genuine UI spec authors UI request, refresh, existing task/report, complete process restart and explicit history recovery. Second UI case covers keyboard/media/compact/disconnect. | Both genuine and both supplemental Electron journeys pending_host/unrun; native OS IME/accessibility are not claimed. |
| A6 | All new regressions are under existing default-discovered paths, with unchanged manifests/dependencies/harness. Executed command outcomes are recorded below and in the command record. | Frozen preparation/final SHA+diff-bound full host gates, COMPLETE isolated Electron suite and fresh independent Review pending_host/unrun. Focused passes do not establish acceptance. |

## Protocol, authorization and failure limits

The [canonical v13 contract](../../CONTRACTS.md#private-exact-routine-occurrence-v13-issue-115)
freezes the sole public triple, strict version/operation/kind and fixed safe errors,
4096-byte request/reply bounds and 8-read-plus-1-lookup ceiling. Production checks
private access, current source registry/native ownerless-unforked metadata and
matching ledger before keyed routine/occurrence validation. Views are disposed;
omitted/null optional native owner/parent fields are accepted. No catalog/entry
or transcript scan, task refresh, commit/document creation/reconciliation/wake/
admission/dispatch occurs; absent reads are marker-free. Archive/end/later revision
and removed execution capabilities do not invalidate authorized historical reads.

Acknowledgement validation failure remains unknown and retains the original
in-window operation. Retry is explicit, serialized and same UUID/revision/closure.
Status failure preserves clearly labelled last-confirmed content and disables
Open; it cannot replace immutable fields or any established task UUID. Navigation,
disconnect/unmount and newer reads/receipts fence both successes and failures.
Reconnect/remount sends nothing. Accepted focus waits for enabled render, uses
preventScroll/panel-only reveal, and retires on owner movement/navigation. Original
control UUID is distinct from task admission UUID. No unacknowledged app-loss
journal, polling, execution permission, task lifecycle change or storage format
change is introduced. No performance, power-loss or exactly-once claim.

## Tests and actual command evidence

Default new/extended paths:

- Contracts: `packages/contracts/src/occurrence-get.test.ts`.
- Renderer: `run-receipt*.test.ts`, `RunReceipt.test.ts`,
  `occurrence-transport.test.ts` and existing routine/task navigation suites.
- Engine: `occurrence-get-service.test.ts`, `task-confirmation-service.test.ts`
  (actual owned/forked source fixtures), and `proactive-integration.test.ts`
  (genuine beyond-32/MessagePort/native/read-bound/reopen).
- Electron: `tests/desktop/run-receipt.spec.ts` (two genuine native journeys)
  and `run-receipt-races.spec.ts` (two supplemental held-public-port journeys).
  `routine-run-setup.ts` uses supported pinned Harness APIs; the connected native
  regression executes this same helper. Trusted fixtures/runners are unchanged.

The [offline command record](offline-validation.json) captures actual process
statuses/output digests and current input hashes using preinstalled frozen offline
dependencies. Initial local checks caught and corrected a fixture read-spy scope,
a type annotation and source-extracted test dependencies; a first complete test
attempt reported 900/901 passed before receipt focus cleanup moved into its own
layout lifetime. These are test/development observations, not host failures or
Electron evidence. Final corrected-source results follow after command execution.

Docker/Electron are unavailable in Coding and were not attempted. The controller
owns fresh frozen preparation, exact-head full gates, actual isolated Electron and
fresh independent Review. No PR, commit, dependency/policy/harness or GitHub change
is made in this phase.

Final offline verification with the frozen preinstalled dependencies passed:
`pnpm typecheck`, `pnpm test` (**902 core/integration passes; 24 script passes,
one platform skip**), `pnpm build`, `pnpm smoke`, `pnpm bundle-check` and
`pnpm run docs` (**107 Markdown files / 820 local links**). The script suite's
initial docs-checker failure interpreted an inline code example as a Markdown
link; corrected wording and the complete rerun pass. The supplemental mounted
receipt JSX also compiles with the development Contracts condition; it has not
executed in DOM/Electron. The existing exact Desktop bridge-allowlist expectation
adds only `occurrence`; all prior isolation assertions remain.

The final spec-only bridge allowlist adjustment and documentation/result additions
receive a separate post-edit typecheck/docs record. No product implementation or core/script regression
changed in that spec-only adjustment. Four authored feature
Electron cases, the existing exact bridge security case, COMPLETE isolated suite,
final SHA/diff-bound host verification/fresh preparation and independent Review
remain pending_host/unrun. These Coding results do not establish acceptance.

The final keyboard review additionally guards the Run now entry against native
composition/229 activation, matching its new receipt/refresh/open/retry controls.
A default component regression checks prevention and exact explicit binding; the
genuine native spec checks zero sends/receipt before ordinary Enter. Final results
for this addition are recorded separately below.

After the final entry-keyboard addition, full offline verification again returned
process status 0 for typecheck, **903 core/integration tests**, **24 script passes /
one platform skip**, build, smoke, bundle-check and docs (**107 Markdown files /
820 local links**). All four authored feature Electron journeys and the complete
host suite/final independent Review remain pending_host/unrun. The command record's
current `commands` and `inputs` describe this source; earlier attempts remain
explicitly nested historical observations. Only documentation/result metadata was
updated after these passes.


## Supplied host failure: custody discovery counted as a mutation

The supplied complete host run at `99b07eff1598c619f607b36a3af8ee42db509291`
passed frozen preparation, all offline gates (903 core/integration tests, 24
script passes / one platform skip), and **212/213 isolated Electron cases**.
The single failure was the genuine 33rd-occurrence journey in
`tests/desktop/run-receipt.spec.ts`: its final no-mutation assertion observed
one call on `task_confirmation`. All initial receipt/refresh/exact task/report/
Back/editor assertions preceding that check passed; complete restart assertions
were not reached. The paused native receipt and both supplemental receipt race
journeys passed at that supplied head. Those supplied logs supersede earlier
statements that no Electron result was available, without establishing acceptance
or a corrected-source pass. Host screenshots/traces are unavailable in Coding.

Connected source shows TaskWorkspace's existing mount effect performs read-only
retained-confirmation discovery. Main's fixed v12 channel multiplexes summaries,
read and reconcile with confirm, retry, acknowledge and release. The spec observer
had counted every call on that channel as a mutation. A new default-discovered
regression executes the actual spec observer with the production recovery
controller; its discovery step reproduced **expected 0 / received 1** before the
correction. The two new diagnostics failed before correction and pass afterward.
They are controlled IPC/controller evidence, not executed Electron evidence.

The spec now records each custody operation, counting only confirm/retry/
acknowledge/release in its existing mutation counter. It still delegates every
request to the original handler and preserves replies/refusals. The regressions
exercise summaries/read/reconcile and every mutation, plus unchanged forwarding
and the other observed channels. The genuine journey retains every zero-mutation,
exact v13 request, single Run now/provider, identity/editor/focus and native
restart assertion. It additionally requires observed custody discovery and checks
zero mutations again after keyless restart. No product code, policy, fixture,
harness, dependency, timeout or retry behavior changes.

Related coverage is the existing receipt/controller/transport suite,
confirmation-recovery/admission-recovery and occurrence task navigation tests.
The host-first rerun target is `tests/desktop/run-receipt.spec.ts`; a focused pass
must be followed by the COMPLETE same-head suite and fresh independent Review.
Those corrected-source Electron/final host gates remain **pending_host/unrun**.
Actual offline rework results and current input/output hashes are recorded in
[the custody-observer command record](custody-observer-validation.json). The earlier
command record remains historical implementation evidence.

Rework-local checks with frozen preinstalled dependencies pass complete workspace
and Desktop-spec typecheck, **203 related routine/receipt/recovery/native tests**,
and documentation validation (**107 Markdown files / 823 local links**). Both new
observer diagnostics are included in default discovery. This phase changes no
production bundle inputs, so build/smoke/bundle checks were not rerun locally;
the supplied previous-head passes are historical. No corrected actual Electron,
complete revised-head regression or independent Review pass is claimed. The
separate correction record retains detecting failures, current checks and input
hashes; the original implementation record remains unchanged.
