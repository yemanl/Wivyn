# P1-004B Skills verification

Issue [#45](https://github.com/Yeman-sker/Wivyn/issues/45), frozen parallel contract [#43](https://github.com/Yeman-sker/Wivyn/issues/43). Base: latest merged main at start, `15c39b6`. Branch: `feat/45-agent-skills`, isolated worktree. This is a standalone Engine module, **not integrated Desktop Skills acceptance**. Shared STATUS/SECURITY/architecture/manifests/indexes remain untouched as explicitly required by #43; the sequential Integrator owns those updates.

See [module architecture, supported specification subset, integration ordering and limitations](../../../apps/engine/src/skills/README.md). The canonical DTO file is `packages/contracts/src/skills.ts`. No new dependencies, runtime, database or permissions.

## Delivered behavior

- Explicit canonical Engine-local root discovery; bounded metadata only before activation.
- Conservative documented Agent Skills YAML/frontmatter subset, isolated fixed validation errors, required matching name/description.
- Default-off Skills; serialized owner enable/disable via injectable strict v1 settings port, with a real existing-Harness Session document adapter.
- Root/file-bound identities invalidate enablement on change; missing, malformed, disabled and unsupported Skills fail safely.
- On-demand read-only instructions marked untrusted; no script execution, arbitrary resource reads, network fetching, environment setup or tool registration.
- Native Pi Durable `wivyn.skills` extension with only `skills_list` / `skills_read`, strict arguments before coercion, model-only callers, replay-safe current-state reads and bounded output/waiting.

## Environment and commands

Host: macOS arm64, Node 22.22.3, pnpm 10.6.0. Installed Pi Durable/Pi AI/Chord 1.2.0. Electron 44.7.2, Playwright 1.64.1. Isolated desktop runner: OrbStack Linux/aarch64, Xvfb, non-root sandboxed Electron, no runtime external network or host mounts.

| Check | Command | Result |
| --- | --- | --- |
| Skills unit/native integration | `pnpm exec tsx --conditions=development --test apps/engine/src/skills/*.test.ts` | 35/35 pass |
| Types | `pnpm typecheck` | Pass, includes unconnected module and its tests |
| Existing suites | `pnpm test` | 169/169 core/integration + 20/20 script tests pass |
| Smoke | `pnpm smoke` | Pass |
| Build | `pnpm build` | Pass, existing application entries only |
| Standalone module compile | Command below | Pass, emits standalone Skills and canonical DTO source without changing shared build config |
| Bundle privacy | `pnpm bundle-check` | Pass |
| Docs | `node scripts/check-docs.mjs` | Pass |
| Actual Electron regression | `pnpm e2e:isolated` | 30/30 pass, exit 0, 1.3 minutes test execution; automatic runner cleanup confirmed |

Standalone compile (temporary output outside Git):

```sh
pnpm exec tsc --target ES2022 --module NodeNext --moduleResolution NodeNext \
  --strict --skipLibCheck --noUncheckedIndexedAccess --exactOptionalPropertyTypes \
  --verbatimModuleSyntax --rootDir . --outDir /tmp/wivyn-skills-compiled \
  apps/engine/src/skills/index.ts
```

The current root `pnpm test` explicitly lists only existing directories. It does **not** discover this new folder, and the existing Engine build follows only production entrypoints. #43 forbids editing those shared manifests/entrypoints. The dedicated test/compile commands above are necessary for this slice; D must add test discovery and shared contract imports/exports while wiring the module. No claim that root build already ships Skills.

The initial fresh-worktree `pnpm test` passed all 169 core tests but one existing script test failed because direct Playwright discovery imports not-yet-built `@wivyn/contracts/dist/index.js`. Running `pnpm build` before repeating `pnpm test` fixed it: 20/20 script tests passed. No source change to that test. The first isolated command was interrupted by the harness shell's 60-second timeout; its own container later exited 0, but the interrupted supervisor could not export final evidence. Only that invocation's container/image were explicitly removed, then the entire command was rerun with a retained supervisor. The recorded 30/30 result is the complete second run, not combined partial runs.

Complete isolated run artifacts (local ignored directory): `e2e-artifacts/run-DIHFib/`, including `result.json`, environment, build/electron logs, actual screenshots/traces and Playwright reports. Recorded container `wivyn-e2e-c9061266-6dd5-41af-9eb7-94109b269d7d` and its image were automatically removed. Selected synthetic verification logs are in this evidence directory. No native macOS GUI session was launched.

## Acceptance coverage

| Requirement / failure mode | Evidence |
| --- | --- |
| Valid metadata, scalar/block frontmatter, Unicode descriptions and CRLF | Loader parser tests; native initial prompt has enabled metadata only |
| Invalid/missing/duplicate claims and duplicate keys | Fixed bounded errors; invalid alias cannot hide valid canonical directory |
| Default disabled, owner opt-in and disable | Loader restart tests and actual native Session settings reopen |
| On-demand body only | Metadata serialization excludes body; a binary body is discoverable but fails only when read; provider initial system context excludes body sentinel |
| Traversal, symlinks/hardlinks, hidden/credential names, nonregular files | Explicit loader adversarial tests including root alias and replaced root |
| Changed/replaced Skills | Old ids become unavailable; replacement defaults disabled; root identity rechecked on access |
| Resource limits | Header/file/metadata/result/error/root enumeration bounds, native output bounds, injected-reader timeout and cancellation |
| Durable restart and corruption | Actual Pi Durable SQLite close/reopen preserves ON/OFF; invalid Session document fails closed without reset |
| Permission escalation | `allowed-tools` rejected; hostile prose returned untrusted; script marker never appears; invented shell/write/enable/workspace calls receive actual native `tool_unavailable` |
| Tool-call guard | Native `modelTools: []` prevents registered list/read calls; strict argument preparation rejects traversal and extra fields without reflecting the extra sentinel |
| Native interrupted recovery | Hold real ToolTask afterTool before result settlement, persist disable, close/reopen/resume: current disabled state returned; subsequent reopen reuses committed result without another provider call |
| Existing behavior | Core memory/workspace/admission suites plus all 30 existing actual Electron scenarios pass |

## Installed API evidence

Verified installed `@earendil-works/pi-durable/package.json` version 1.2.0; `dist/harness/define.d.ts`, `types.d.ts`, `tool.js`, and the existing memory extension/Session adapter patterns. `defineExtension` and `defineTool` type native registrations; `section` supports asynchronous metadata rendering. `prepareArguments` runs before native argument coercion and may emit a fixed error. `callers: ['model']` excludes nested tools. Native resolution checks the conversation's current offered tools; fabricated calls hit `tool_unavailable`. Interrupted ToolTask execution reruns only if both persisted and current replay policies are `safe`; read implementation rechecks current settings/files. `createRegistry().install()` returns void (registration is a separate step). Initial test fixture incorrectly chained it; corrected to the actual API before passing native tests. `defineDoc` Session scope plus `harness.snapshot/commit` stores settings in the existing Engine-owned SQLite without touching upstream schema.

## Security and unfinished integration

Skills are instructions, not permissions. The loader cannot execute scripts, read arbitrary resources, install tools, mutate files, fetch URLs or change environment. Full instructions and metadata are untrusted; a model may still follow malicious prose through any independently authorized tools. No complete prompt-injection resistance claim.

Stable owner-controlled Linux/macOS local trees only; portable checks cannot eliminate hostile ancestor-directory races, reversed concurrent swaps, mount changes or blocked filesystem calls. Windows and OS-level isolation are outside this slice. Conservative names are not secret-content detection; allowed files may contain private information. Loaded content may reach the configured provider and persist in native history; disabling prevents new reads but does not erase prior results or provider copies. Timers stop waiting, not already-started filesystem operations. Repeated model calls do not have a conversation-wide quota.

Integrator must establish sticky private-history classification **before** metadata/model preparation or resume, protect configured/prior Skill context from HTTP, validate owner-only enablement IPC, add source/package exports and default test discovery, preserve memory/workspace policy and run actual Skills Desktop E2E. No private IPC or UI is exposed here. Shared documentation updates belong to that integration PR. SkillSettingsDoc is retained even when its enabled list becomes empty; that fact helps integration but is not itself implemented HTTP enforcement. A settings write with an uncertain reply must be reconciled via current discovery, not described as definitely uncommitted.

Future extension points are documented in the module README: broader audited YAML support, policy-bounded resources, private management UI and stronger OS traversal isolation. Remote marketplace/install, self-authoring and script execution remain separate Issues. No performance or model-quality improvement is claimed.
