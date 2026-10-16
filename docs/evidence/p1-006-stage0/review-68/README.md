# PR #68 review follow-up

Review against `c2a9a108fb8c15eabec720b046889aff3dcf5654`:
[P1 proposal recovery](https://github.com/Yeman-sker/Wivyn/pull/68#discussion_r4290985792),
[P2 summary paging](https://github.com/Yeman-sker/Wivyn/pull/68#discussion_r4290985794).
This follow-up changes only Stage 0 contracts/preflight/docs and a deterministic
legacy test assertion. No production module, v7 transport route or UI is enabled.

## Fix mapping

- **P1:** add strict `routine_proposal_get` and `routine_proposal_page`, client
  lookup/discovery methods, immutable preview + separate disposition DTO,
  pending-summary DTO and RoutineProposalReadPort. Public Inbox discriminants
  `routine_proposal` and `action_approval` prevent cross-flow UUID ambiguity.
  The contract defines pending-only discovery, expired/confirmed/superseded
  lookup, original expiry retention, not_found, bounded cursor semantics and
  no-write empty reads. The new synthetic read adapter over actual native SQLite
  families closes/reopens, discovers a proposal without the original Renderer
  payload, retrieves the exact preview by ID, and observes **zero commits**
  during reads. Expiry changes only the derived state; preview/digest/expiry
  remain unchanged; no plan is activated. This is a compatibility handoff, not
  A's production catalog or confirmation implementation.
- **P2:** add flat TaskSummary with public identity/status, <=240 UTF-16-unit
  instruction preview, lifecycle/result metadata and execution accounting. No
  full content/answer/nested TaskView. Use it in page replies/client/history
  ports, A admission/reconcile and C delivery-status reads. Admission mutations
  return task_summary; only task_detail/result_get fetch full text. Maximum
  complete 32-item envelopes with a 512-character cursor are parsed then
  measured as UTF-8 JSON; control characters, escaped quotes/backslashes, lone
  surrogates, CJK and emoji exercise encoding boundaries. The old full-detail
  overflow is reproduced and rejected by the new schema. IPC cap stays 4,000,000.
- **CI random false positive:** keep an actual failing synthetic HTTP provider,
  use fixed task UUID `47c56c64-237c-401a-986e-505c1d2eaf8a`, assert the entire
  expected safe public projection and absence of the actual private diagnostic.
  Do not scan UUIDs for a bare status number; changed status/reason/answer/extra
  diagnostic fields still fail. No production implementation changed.

CONTRACT, ADR-0007, Engine-only ports, package/module README and STATUS are
updated together. Old initial evidence/logs retain their original context.

## Validation

All commands completed with exit 0; exact expanded commands and exit codes are
in [checks.json](checks.json). This revision adds three tests to the initial
357-test core baseline; old evidence remains the initial-head record.

| Command | Result | Log |
| --- | --- | --- |
| `pnpm install --frozen-lockfile` | Passed; no dependency changes | [install](install.log) |
| `pnpm typecheck` | All packages and Desktop tests passed | [typecheck](typecheck.log) |
| Focused contracts/preflight + legacy TaskService suites | **26/26** | [focused](focused.log) |
| `pnpm test` | **360/360 + 20/20** | [full test](test.log) |
| `pnpm smoke` | Passed | [smoke](smoke.log) |
| `pnpm build` | Passed | [build](build.log) |
| `pnpm bundle-check` | Passed | [bundle](bundle.log) |
| `node scripts/check-docs.mjs` | Passed | [docs](docs.log) |
| `pnpm e2e:isolated` | **46/46**, no retries/failures | [Electron](electron.log), [summary](electron-summary.json) |
| `git diff --check` | Passed | No whitespace errors |

The maximum-envelope test reproduces **4,632,172 bytes** for the old full-detail
page and **69,004 bytes** for the summary page, with every tested envelope parsed
before measurement and the cap unchanged at **4,000,000 bytes**. These fixtures
fill optional lifecycle/execution metadata too, so the old size differs from the
review's simpler reproduction while demonstrating the same overflow.

Actual isolated run: `e2e-artifacts/run-1IwxYl`, Linux/aarch64 on OrbStack with
Xvfb and Electron 44.7.2 / Node 24.21.0, sandbox/non-root/network off. Runtime
container and unique image tag cleaned up. Screenshots/traces/HTML remain in
that ignored run directory; JSON result and test outcomes are committed above.
No native Mac GUI, Computer Use, or bypass variable was used.

Stage 0 remains preparation only: production A/B/C/D behavior and platform
certification are not asserted. GitHub CI will rerun on the pushed revision;
its final status is reported on PR #68 rather than inferred from local checks.
