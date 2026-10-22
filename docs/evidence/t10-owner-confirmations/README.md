# T-10 owner-confirmation cards

Status: implemented and validated on the review branch; final independent acceptance review pending.

## Scope and behavior

One `OwnerConfirmation` composes AI Elements Confirmation with Nova Alert and ConfirmationAction/Button. Existing file review (including the exact ActionDestination), routine proposals, task allowance review, retained task-confirmation recovery and memory deletion retain their original text, payloads, callbacks, control order and authority. Native section/group names, review and cleanup refs, keyboard/IME guards, disabled versus guarded aria-disabled behavior, and the saved-review scroll region remain.

Source labels identify the existing operation category; original immutable attribution and review facts remain selectable text. Existing effect facts occupy an inset list with add/change/remove markers. Expired routine/file states and unknown/failed states use canonical rose. Library Alert's default assertive role is overridden through its public API: the existing named section and specific status/alert nodes keep announcement ownership.

The small handwritten wrapper is necessary to adapt native Wivyn records to library presentation without an AI SDK execution path. Native callbacks and recovery controls cannot use request-only ConfirmationActions gating: terminal Deny/Approve remain visibly disabled, while explicit Resume/reconcile/retry/acknowledge retain their original availability. The footer therefore composes ConfirmationAction directly. No hold, timer, automatic approval, model approval dispatch, new permission, DTO, Engine, host, apps/web or trusted fixture/runner change is included. Single-step MCP permissions remain their existing feature controls for T-12.

## Library provenance

Generated with the existing renderer configuration and pinned CLI:

```sh
pnpm dlx shadcn@4.22.1 add @ai-elements/confirmation -c apps/renderer --yes --overwrite
```

Official registry: <https://ai-sdk.dev/elements/api/registry/confirmation.json>.
Nova Alert and AI Elements Confirmation are copied source. Button was already identical; no dependency, manifest or lockfile changed. Import paths and the explicit React namespace follow existing Node SSR-compatible adaptations. Canonical token CSS changes presentation, retaining library structure and public behavior. No new dependency is required; the renderer uses its existing exact pins.

## Verification

Working-tree local checks passed renderer typecheck, 1,030 core/integration tests and 32 script tests on macOS. These are diagnostics, not frozen exact-head or Electron acceptance.

The existing native Action, expired-routine, task-confirmation and memory journeys now capture actual review/answer states, including both desktop sizes for file review. Explicit viewport checks precede capture. Original assertion coverage remains; the Action unit traversal follows the added library button composition while retaining exact decision/digest/count assertions. An added default-discovered SSR regression covers terminal visibility and risk/expiry styling without converting entire reviews into live alerts. Native forced-color coverage also compares a guarded terminal approval with the actual system GrayText color, preventing the primary variant from masking its disabled appearance.

## Actual frozen verification

Product/test head: `5d79f4f2a32e4362d80c5319bbc91ae9e1ea191e`, based on merged T-9 `0e8cc2cfd0c167d24858bbf18a0bddf2b9a38bb7`.

| Check | Actual result |
| --- | --- |
| Frozen preparation, docs and complete typecheck | Passed in Docker, Node 22.22.3 / pnpm 10.6.0 |
| Core/integration tests | 1,030 passed |
| Script tests | 31 passed; one existing Linux platform skip |
| Smoke, build and bundle-check | Passed |
| Focused affected Electron journeys | 16/16 passed |
| COMPLETE isolated Electron suite | 245/245 passed, zero failures/retries/skips |
| Frozen renderer production graph | 105 external package names; zero duplicate versions |

The owner-local `state/manual-t10-evidence.json` binds the exact source/test and
upstream registry hashes, frozen package versions, complete/focused reports and
these actual PNGs. The artifact roots are:

- `/Users/yem/.local/share/wivyn-loop/snapshots/manual-t10-5d79f4f2a32e4362d80c5319bbc91ae9e1ea191e/e2e-artifacts/run-8MBTxH`
- `/Users/yem/.local/share/wivyn-loop/snapshots/manual-t10-5d79f4f2a32e4362d80c5319bbc91ae9e1ea191e/e2e-artifacts/run-fQ4xY6`
- `/Users/yem/.local/share/wivyn-loop/snapshots/manual-t10-5d79f4f2a32e4362d80c5319bbc91ae9e1ea191e/e2e-artifacts/run-DJWOiI`
- `/Users/yem/.local/share/wivyn-loop/snapshots/manual-t10-5d79f4f2a32e4362d80c5319bbc91ae9e1ea191e/e2e-artifacts/run-X3v6Lz`

| Actual Electron screenshot | SHA-256 |
| --- | --- |
| t10-file-answers-760x560.png | `0618b40f06102de7f6d07c977754d4480953fdcc18fe54a0529f4c361c1a7df5` |
| t10-file-answers-900x700.png | `9c0a3f4ac7e3c8d6468c7323c4aad0fa986913c9b8dd3b7401cf4524beea40d6` |
| t10-file-review-760x560.png | `d081ae0dd1a6e6e9aaa90a1059c5f1619dff7161bf77ccbacd75453ff438eeb1` |
| t10-file-review-900x700.png | `87430c0971c6862d767085aee9e64245477b66aa7d41cfa8ec71a755ffeece8d` |
| t10-memory-delete-answers.png | `601d692499204048fced6b033dacf9bc48e2f9bb0006cf4ea9601662e8c5c059` |
| t10-memory-delete-review.png | `601d692499204048fced6b033dacf9bc48e2f9bb0006cf4ea9601662e8c5c059` |
| t10-expired-routine-answers.png | `fbd14d4d45db606b144c197caae074a914297355e754cf0fa231d3b7dfb662e7` |
| t10-expired-routine-review.png | `d8c4312763178a583fdd091d45e74f986a7f71a8b6fae71a3d149c6598ed5e1c` |
| t10-retained-confirmation-answers.png | `5d2d3af5f15786eb8e8a0596d90b49d202e0a157d0f5bc6e5cc9eb029597ecfd` |
| t10-retained-confirmation-review.png | `939842708bca786c596afaf0e48f424db576ed32a4b1bea269755fa06963076b` |
| t10-task-allowance-answers.png | `bc165a9cfe60e48018dd56e23678854f20bd24e2893afbc18a6e80e18a323252` |
| t10-task-allowance-review.png | `bc165a9cfe60e48018dd56e23678854f20bd24e2893afbc18a6e80e18a323252` |

These images use isolated synthetic data and the real Electron client area.
File review/answer pairs cover both 760×560 and 900×700 windows. Routine expiry,
task allowance, retained confirmation and memory deletion each have separate
review/answer captures because exact metadata and previews remain available in
the existing scrollable views. Capture checks require the relevant source/effect
or answer to be in the actual viewport. Native titlebar is outside the PNG.
Image inspection and final fresh independent Review remain acceptance steps.

Documentation-only delivery reruns ordinary frozen/offline gates and inherits
this exact complete Electron proof under existing policy. Final SHA and diff
binding are retained separately in `state/manual-t10-delivery.json`. T-11 through
T-14 remain ordered follow-ups. Native OS IME/screen-reader/tray, Windows and
packaging certification remain unverified.
