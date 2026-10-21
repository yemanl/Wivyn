# Issue #124: Tailwind, Nova and dark renderer foundation

The renderer builds through Tailwind CSS v4, uses the official CLI-generated
Radix Nova Button for existing Send/Retry admission, and mounts one window-level
MotionConfig (`reducedMotion="user"`) and one dark Sonner Toaster. Canonical dark
colors, system fonts and shared reading typography apply to the existing shell,
memory/MCP panels and Find highlights. Screen structure, copy, navigation and
Engine/admission/recovery ownership remain intact. No shipped toast demo or
automatic toast is added.

Implementation and authored regressions are **ready_for_validation**. Actual
Electron, comparable before/after screenshots, host lockfile preparation/frozen
installation, final exact-head checks and independent Review are
**pending_host/unrun**. This record does not establish Issue acceptance.

## Upstream and dependency provenance

[Machine-readable provenance](provenance.json) records exact package versions,
npm tarball integrity, fetched official source hashes, CLI commands, generated
file hashes and recursive dependency audits. Official schema and registry JSON
were fetched directly in the network-enabled sandbox. The earlier unavailable-
network description was an implementation-time limitation and no longer applies.

- CLI: **shadcn 4.22.1**, installed outside the repository in `/tmp/wivyn-cli`.
  Official schema selects **`radix-nova`**, React/TSX, Lucide, renderer-local
  `@/components/ui` aliases, and the three official agent registry templates.
- Actual generation: `npm_config_lockfile=false node /tmp/wivyn-cli/node_modules/shadcn/dist/index.js add utils button --cwd apps/renderer --yes`.
  Generated Button and utils files match upstream registry content byte-for-byte;
  component behavior/structure is not rewritten. The CLI's current class utility
  is **cn 0.5.0**, from shadcn-ui/cn. It is the sole direct class-merging utility;
  unnecessary direct clsx/tailwind-merge packages are not added.
- Runtime pins: radix-ui **1.8.1**, class-variance-authority **0.7.1**, cn **0.5.0**,
  lucide-react **1.61.0**, motion **14.5.0**, sonner **2.0.8**. Build pins:
  tailwindcss and @tailwindcss/vite **4.3.3**. The owner deps grant covers this
  renderer foundation and its required Radix/CVA/class utility support.
- [Tailwind's Preflight documentation](https://tailwindcss.com/docs/preflight)
  supports separate theme/utilities imports. Preflight is intentionally omitted
  so existing native control resets and compact desktop geometry keep ownership.
  The canonical theme provides semantic `@theme inline` bindings. Existing CSS
  is unlayered and remains above generated utility/component layers.
- Sonner **2.0.8** exports `sonner/dist/styles.css` and also calls `__insertCSS`
  from its JavaScript. The renderer bundles the supported CSS export locally and
  uses Rollup's `treeshake.manualPureFunctions` to remove that redundant call and
  unused helper. A production-build regression verifies both facts. This is a
  renderer build adaptation; upstream runtime/CSS files and the strict Main CSP
  remain unchanged. The test-owned presentation bundle uses the same Vite config.
- Sonner's supported theme/classNames/icons API supplies fixed dark presentation,
  canonical colors, Lucide icons, one focus outline and local reduced-motion and
  forced-color overrides. Motion uses its documented user preference policy.
  No next-themes, remote assets, renderer network API or additional product flow.

The historical no-lockfile Coding audit (`pnpm list --prod --depth Infinity`) reports **90 packages and zero
version duplicates**. Recursive workspace audit also reports three existing
Engine-side duplicate names: agent-base, https-proxy-agent and
@aws-sdk/token-providers. All three already occur in the original lockfile.
The sandbox's no-lockfile installation resolves the newer token-providers branch
as 3.1153.0 rather than the original 3.1150.0. No unrelated manifests or pnpm
configuration changed. The initial Coding phase left the lockfile byte-identical for host regeneration.
The supplied host run at `010379145263de7f28beefad4b1638bd4c27a828` subsequently
passed frozen installation. This phase has now retained an actual
[frozen snapshot audit](frozen-production-audit.json) and compressed raw
[renderer listing](frozen-renderer-list.json.gz) /
[workspace listing](frozen-workspace-list.json.gz). The repository and installed
lockfiles have identical SHA-256
`298920929cfcf7ad4329452f26b6fbaac82f762fd11774609d238f2746eee1fa`.
The renderer has 90 package names and zero duplicate versions; the wider graph
has 192 package names and the same three duplicate names. The frozen
token-providers pair is **3.1127.0 / 3.1150.0**, correcting the earlier
no-lockfile measurement of 3.1153.0. Final host SHA/diff binding and a direct
baseline graph comparison remain pending. A claim of zero duplicates across
the entire workspace is **not** made.

## Connected implementation and regression map

| Criterion | Implementation | Evidence / remaining host work |
| --- | --- | --- |
| A1 | Renderer Vite Tailwind plugin, components.json official Nova/registry config, TS/Vite aliases, unmodified generated Button and Lucide Send/Retry icons. | Production build regression confirms generated shrink-0 and bg-primary rules. Native regression checks computed utility rendering, accessible Send/Retry, keyboard activation, exact retained UUID/message and one native admission after full restart; pending_host/unrun. |
| A2 | One theme.css palette and Tailwind bindings; semantic text/surface separation, opaque panel colors, fixed dark mode, common system 15px/1.75 reading, pale/wisteria Find, single focus outline. | Script palette/contrast tests pass. Native OS light/dark, both sizes, computed text, Find distinction/forced colors and memory inheritance are authored; pending_host/unrun. |
| A3 | Presentation wraps the existing App independently of panels; one MotionConfig and dark Toaster, no automatic toast. | Root wiring/build tests pass. Native host identity/navigation test plus supplemental production presentation/Motion context/reduced-motion/toast/keyboard/CSP exercise authored; pending_host/unrun. |
| A4 | Existing state controllers/transport unchanged; native Button forwards original type/disabled semantics; CSS preserves compact layout and stable selectors. | All 1,029 core/integration tests pass. Existing workspace theme/IME/229/clipboard/4000-character/growth/focus/scroll assertions retained. Full Electron preservation remains pending_host/unrun. |
| A5 | Exact renderer-only dependency pins and retained actual frozen snapshot listings, tied to matching repository/installed lockfile hashes. | Review at b6c556fe40b391a9ccac17d01a4f973de6ddb7f2 accepts A5 after verifying retained hashes and reconstructing the baseline graph from the full diff. Renderer has zero duplicate versions; wider duplicates predate this Issue. |
| A6 | This evidence map, provenance, actual command/source hashes and one baseline-compatible native comparison spec with a pending 26-pair capture index. | No baseline/final screenshots were supplied or executed here. Exact-head host gates, actual capture/comparison and fresh independent Review remain pending_host/unrun. |

[Foundation script tests](../../../scripts/renderer-foundation.test.mjs) were
added before implementation and failed 0/2 on the missing root/config. They now
include a production-build test that executes the production Vite pipeline, checks actual
utility output, rejects uncompiled CSS/Preflight and verifies absence of Sonner's
runtime injection. A production static-render regression additionally verifies the
idle Sonner section remains mounted while its list is absent until a toast exists.
The two earlier [theme tests](../../../scripts/renderer-theme.test.mjs)
cover shared palette semantics and readable foreground/background contrast.

[renderer-foundation.spec.ts](../../../tests/desktop/renderer-foundation.spec.ts)
authors two genuine Engine/SQLite journeys for exact retained admission restart,
persistent Sonner-section continuity, pending/failed/expanded draft states and compact geometry.
Its third journey is explicitly **supplemental**: it temporarily detaches the
ordinary root and mounts production Presentation with test-owned Motion probes and
a toast trigger, then restores the ordinary root. It uses the actual renderer
Vite configuration and real Electron CSP; it does not claim native persistence.
There is one visible toaster during the exercise and no shipped test hook.

[renderer-theme.spec.ts](../../../tests/desktop/renderer-theme.spec.ts) adds the
native theme/Find/panel journey. [workspace.spec.ts](../../../tests/desktop/workspace.spec.ts)
retains every substantive assertion and native OS-preference case, adds dark
computed checks under each preference, and compares composer focus to `--ring`
instead of the former text-valued `--muted`. Related unchanged preservation suites
include conversations, Find/result-Find, memory, MCP, routine-run receipts and
Run now custody/recovery. No prior failed Electron files were supplied.

## Actual checks and limits

[Initial command/input record](offline-validation.json) retains historical command
results and input hashes from implementation. The clean-install and Review
evidence records below describe their later source snapshots separately. Commands
used Node 22.22.3 and pnpm 10.6.0; the table below is historical implementation evidence.

| Check | Result |
| --- | --- |
| `pnpm typecheck` | Passed, including all Desktop specs. |
| `pnpm test` | Passed: 1,029 core/integration tests; 30 script passes, one platform skip. |
| Foundation/theme scripts alone | 6/6 passed, including actual production Vite compilation. |
| `pnpm smoke` | Passed against real native Engine/SQLite. |
| `pnpm build` | Passed; retains Vite's large-chunk warning. |
| `pnpm bundle-check` | Passed: frontend secrets/runtime and production test-hook exclusions. |
| Supplemental JSX compilation through the real renderer Vite config | Passed; injection helper absent and NODE_ENV resolved. This does not execute DOM/Electron. |
| `pnpm run docs` | Final result in command record. |
| COMPLETE isolated Electron and fresh independent Review | pending_host/unrun. |

The production renderer build requires compiled contracts. An earlier local root
build provided those artifacts, masking the script regression's missing setup.
The [clean-install correction](#clean-install-regression-prerequisite-correction)
now builds that dependency inside the regression itself. Supplemental compilation caught that
esbuild's pure option did not remove Sonner's locally bound helper; the authored
exercise now uses the production Vite/Rollup pipeline. Typecheck also caught and
corrected an authored snapshot-shape assumption and Vite watch-result narrowing.
Those failed checks are not passing evidence; final corrected checks are recorded.

No real Electron screenshot was captured here. The fixture will write
`foundation-ready-*`, `foundation-expanded-*`, `foundation-pending-*`,
`foundation-failed-*`, `theme-find-*`, `theme-memory-*` and
`foundation-toast-reduced-motion` captures via its existing output path. Existing
workspace captures supply answered/focus/clipboard/expanded states. The host must
capture equivalent synthetic baseline states at **900×700 and 760×560**, bind both
sets to baseline/final SHA and diff identities, and record actual artifact paths
and isolated environment. No screenshot/source-SHA evidence is invented.

Linux/Xvfb verification still does not certify native macOS IME/screen readers,
Windows, packaging or installer behavior. No performance, power-loss or
exactly-once-effect claim is made.

## Clean-install regression prerequisite correction

Supplied host validation at `010379145263de7f28beefad4b1638bd4c27a828` passed
frozen installation, docs, complete typecheck and all 1,029 core/integration tests.
The script suite finished 29 passed / 1 failed / 1 skipped. Its production Vite
regression could not resolve `@wivyn/contracts`: `pnpm test` runs before the root
build, and the contracts production export points to ignored `dist/index.js`.
Smoke/build/bundle and Electron were not reached in that supplied failed run.

The same focused regression failed locally with compiled contracts absent:
3 passed / 1 failed in renderer-foundation.test.mjs. The regression now awaits
`pnpm --filter @wivyn/contracts build` before invoking the unchanged production
Vite configuration. A prerequisite failure rejects the test before Vite starts.
It keeps every utility, local Sonner CSS, absent injection, compiled CSS and omitted
Preflight assertion. No source alias, development resolution condition, product
code, manifest, lockfile, test script or trusted harness change is introduced.

All six focused foundation/theme checks pass. To reproduce host ordering, Coding
then removed only the ignored contracts output created by that focused check and
ran `pnpm test` with `packages/contracts/dist` absent: **1,029 core/integration
passes and 30 script passes, one platform skip**, exit 0. This demonstrates the
regression prepares its own production prerequisite after a clean installation;
a preceding manual build is unnecessary. The [separate correction record](rework-validation.json)
binds actual process results, output hashes and corrected source inputs.

Related native files remain `renderer-foundation.spec.ts`, `renderer-theme.spec.ts`
and `workspace.spec.ts`, alongside the unchanged conversation/Find/panel/recovery
suite. No prior failed Electron file was supplied. Complete corrected-head host
verification, actual Electron, comparable screenshots and fresh independent Review
remain **pending_host/unrun**. The earlier local record is historical and does not
establish acceptance of this corrected source.

## Independent Review: frozen graph and comparable captures

Review at `bc811ce8bddd2cfc30b18c3bb4abdaa41b94193b` passes A1–A4 and
reports frozen installation and all ordinary checks passing (1,029 core/integration
passes; 30 script passes / one platform skip). It returns REWORK for two P2 evidence
gaps: the final frozen dependency audit and comparable source-bound baseline/final
Electron screenshots. The concurrently running Electron suite is not a finding;
no result for it was supplied to this phase. No production defect was identified.

The old audit mismatch is directly observable: the actual frozen graph lists
3.1150.0 where the earlier no-lockfile record lists 3.1153.0. The new frozen record
retains both raw listings, their compressed/uncompressed hashes, actual commands
and exit codes, matching installed/repository lockfile hashes and product input
hashes. It separates zero renderer duplicates from the three wider duplicates.
The supplied Review confirms those names and existing versions predate this Issue;
a direct baseline listing and final SHA/diff association still require the host.
The earlier audit remains explicitly historical rather than being relabelled as
final evidence. No dependencies or lockfiles were modified in this phase.

The screenshot gap remains **open pending host execution**. No baseline checkout,
Git metadata, PNG artifacts or comparison index was supplied in the Coding snapshot.
A read-only request for the public PR API returned 404, so no baseline ancestry or
artifact identity was inferred from it. Docker and Electron execution are unavailable
here. Documentation, new capture calls and typechecking do not resolve this finding.

To make the required host execution concrete, one new default-discovered
[comparison journey](../../../tests/desktop/renderer-comparison.spec.ts) uses only
pre-existing public UI/bridge APIs, enabling the same test source to be applied to
both baseline and final isolated snapshots. It asserts readiness, native pending →
answered/failed states, two Find matches, panel readiness, visible composer/status,
keyboard focus and unchanged expected provider count. It captures 26 state/size pairs:
ready, expanded draft, pending, answered, Find under native dark/light, Find with
forced colors/reduced motion, composer focus, Memories, Skills/MCP, Inbox and failure,
each at 900×700 and 760×560. No presentation-specific expected color, Nova import,
Toaster assumption or changed fixture is needed on the baseline. Baseline execution
has not been demonstrated in Coding.

When executed, that spec attaches `renderer-comparison-state-index.json` with each
actual PNG path and SHA-256, measured viewport/media preferences, capture-spec hash,
selected renderer/lockfile source hashes and Electron/Node/platform versions. The
[comparison plan](comparison-plan.json) supplies all 26 pair names with **null**
baseline/final paths, SHA/diff identities and comparison outcomes until the host
collects them. It is a plan, not a completed artifact index or visual pass.

Host completion requires selecting the real pre-#124 base from PR ancestry, recording
any test-only overlay separately, and running the identical comparison spec through
the unchanged `pnpm e2e:isolated` protocol on baseline and final. Retain both runs'
actual `environment.json`, PNGs and attached state indexes in controller storage;
record baseline/final source SHA/diff, full commands and paths in the pair index.
Capture-specific runs are diagnostic; the COMPLETE final suite and fresh Review
remain mandatory. The host also retains final-head production listings and a direct
baseline comparison. These two Review findings are not declared accepted/resolved
by this Coding phase.

Current checks and source/artifact hashes are recorded in the
[evidence-readiness record](evidence-readiness.json). Complete workspace/Desktop
spec typecheck and all six affected foundation/theme script checks pass locally.
No new product regression is justified by an evidence-only finding; all existing
behavioral assertions remain intact. No product, manifest, lockfile, trusted
harness, test-discovery script or policy change is made.

## Latest Review: dependency proof accepted; screenshot proof still required

Supplied independent Review at `c1d427554134a29f6d850f7e843421d14902990d`
again passes **A1–A5** and reconfirms the same sole screenshot-evidence P2. It verifies the compressed/uncompressed dependency listing hashes,
product input hashes and exact lockfile identity, and reconstructs the baseline
lockfile from the full diff. All versions of the three wider-workspace duplicate
names already existed before this Issue. This supersedes the earlier pending
baseline/audit statements for that reviewed head. The original measurements remain
unchanged; this is a supplied Review conclusion, not a new baseline reconstruction
performed by Coding.

The sole remaining P2 is **A6's actual screenshot comparison**. Review explicitly
states that validation evidence, rather than speculative product code, is required.
The existing [comparison plan](comparison-plan.json) still has 26 planned pairs,
zero baseline artifacts, zero final artifacts and no baseline/final source SHA or
diff identity. No new Issue #124 captures, attached state indexes, baseline source
checkout or final Electron result were supplied in this phase. Historical images
under other Issues depict different feature/source snapshots and are not substituted
for an equivalent pre-#124 baseline or a final comparison.

The [native comparison journey](../../../tests/desktop/renderer-comparison.spec.ts)
and its collection procedure above are already concrete and remain unchanged.
The controller must execute the same capture source on its actual baseline and
final isolated Electron snapshots, retain their source SHA/diff, environment,
commands, any test-only overlay and actual PNG paths/hashes, and report comparison
observations. Its concurrent complete-suite result remains separate and unknown
here. The final complete suite, final exact-head verification and fresh independent
Review remain mandatory.

Coding preserves product code, tests, manifests, lockfiles, capture-plan nulls and
all substantive assertions. No new regression is warranted for absent host artifacts;
a test or documentation edit cannot demonstrate those images. Actual capture and
comparison remain **pending_host/unrun**, and the P2 finding is **not resolved**.
Implementation remains **ready_for_validation** under the assigned Coding/host
boundary. The [latest Review-readiness record](review-readiness.json) separates
supplied Review facts, newly executed checks and the unchanged missing evidence.


## Host-completed comparison evidence (2026-10-21)

This section supersedes the earlier pending screenshot statements, which record what Coding had available before host collection. The host has now run the exact same comparison spec on baseline `eb30e122763bbcd8a8a69e06c5b7af1ec413fb47` and product candidate `22254cb7f1b453e84d99fe9dc7cf57eec13ea96e` using the trusted isolated Linux/Xvfb Electron runner. Only the comparison test was overlaid onto the baseline; its SHA-256 is `d9cc568fff6cb2d6c2e9b51069ee429930b9a10fa66b6645b0465107085b72d2`. No baseline product, dependency or fixture was changed.

All **26 pairs / 52 real PNGs** are retained in [the completed index](comparison-plan.json), with source identities, host artifact paths, measured viewport/media, exact PNG hashes and per-state observations. Both runs use the same Linux/arm64 Electron 44.7.2 / Chromium 152.0.7977.149; requested outer windows are 900×700 and 760×560, measured content viewports 900×673 and 760×533. Hashes in both attached state indexes were verified against committed source snapshots.

[Ready/expanded/pending/answered](comparison/contact-1.png) · [Find and accessibility media](comparison/contact-2.png) · [Focus and panels](comparison/contact-3.png) · [Failure states](comparison/contact-4.png). Individual unscaled images and their hashes are linked in the JSON index. All content is synthetic fixture data.

Visual inspection found the expected dark-token/typography/icon changes, retained navigation/composer/status, focus outlines, Find distinction and panel scroll. Native OS-light intentionally leaves the final renderer dark. Two timing differences are recorded rather than hidden: provisional streaming text has arrived in one final pending frame, and the Agent label differs in the failed frames. These are not pixel-identical snapshots or a claim of identical event timing. Static reduced-motion screenshots do not independently prove animation suppression. Behavioral/media assertions and the complete Electron suite remain separate gates.

Candidate `22254cb7f1b453e84d99fe9dc7cf57eec13ea96e` passed docs/typecheck/1,029 core-integration tests/30 script tests (one platform skip)/smoke/build/bundle-check and **243 complete isolated Electron tests**. The capture collection is complete; the new evidence-only head still requires final exact-head verification and fresh independent Review. No implementation, dependency, fixture or test assertion changes were made for this evidence completion.
