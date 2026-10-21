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

Renderer `pnpm list --prod --depth Infinity` reports **90 packages and zero
version duplicates**. Recursive workspace audit also reports three existing
Engine-side duplicate names: agent-base, https-proxy-agent and
@aws-sdk/token-providers. All three already occur in the original lockfile.
The sandbox's no-lockfile installation resolves the newer token-providers branch
as 3.1153.0 rather than the original 3.1150.0. No unrelated manifests or pnpm
configuration changed. The checked-in lockfile remains byte-identical; the host
must independently regenerate it and record the final frozen graph. A claim of
zero duplicates across the entire workspace is **not** made.

## Connected implementation and regression map

| Criterion | Implementation | Evidence / remaining host work |
| --- | --- | --- |
| A1 | Renderer Vite Tailwind plugin, components.json official Nova/registry config, TS/Vite aliases, unmodified generated Button and Lucide Send/Retry icons. | Production build regression confirms generated shrink-0 and bg-primary rules. Native regression checks computed utility rendering, accessible Send/Retry, keyboard activation, exact retained UUID/message and one native admission after full restart; pending_host/unrun. |
| A2 | One theme.css palette and Tailwind bindings; semantic text/surface separation, opaque panel colors, fixed dark mode, common system 15px/1.75 reading, pale/wisteria Find, single focus outline. | Script palette/contrast tests pass. Native OS light/dark, both sizes, computed text, Find distinction/forced colors and memory inheritance are authored; pending_host/unrun. |
| A3 | Presentation wraps the existing App independently of panels; one MotionConfig and dark Toaster, no automatic toast. | Root wiring/build tests pass. Native host identity/navigation test plus supplemental production presentation/Motion context/reduced-motion/toast/keyboard/CSP exercise authored; pending_host/unrun. |
| A4 | Existing state controllers/transport unchanged; native Button forwards original type/disabled semantics; CSS preserves compact layout and stable selectors. | All 1,029 core/integration tests pass. Existing workspace theme/IME/229/clipboard/4000-character/growth/focus/scroll assertions retained. Full Electron preservation remains pending_host/unrun. |
| A5 | Exact renderer-only dependency pins; original lockfile unchanged for independent host regeneration. | Build and bundle-check pass. Renderer graph has no duplicates; broader existing duplicates disclosed above. Final host frozen install/audit pending_host/unrun. |
| A6 | This evidence map, provenance and actual command/source hashes. | Local checks below pass. Complete exact-head host verification, real screenshots and fresh independent Review pending_host/unrun. |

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

[Command/input record](offline-validation.json) contains actual logs' hashes and
current source/test hashes. Commands ran with Node 22.22.3 and pnpm 10.6.0.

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

An initial renderer-only build lacked the normally preceding contracts build;
the root `pnpm build` fixed build ordering. Supplemental compilation caught that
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
