# Engine Skills (Issue #45)

Local discovery, opt-in enablement and read-only Pi Durable access. P1-004D now wires this module into the real Engine/Desktop under [Issue #47](https://github.com/Yeman-sker/Wivyn/issues/47); see [integration evidence](../../../../docs/evidence/p1-004d/README.md). The original standalone handoff instructions below remain useful as module lifecycle requirements; production contracts now use stable package imports and default tests discover these suites.

Entrypoints are in `index.ts`: `createSkillsLoader`, `createSkillsExtension`, `createSkillSettingsPort`, `SkillSettingsDoc`, `SkillError`, `SKILL_LIMITS`, and port types. Pure versioned DTO schemas live in `packages/contracts/src/skills.ts`; paths are Engine-derived root-relative identities, never arbitrary tool inputs or OS grants.

## Supported specification subset

Reviewed [Agent Skills specification](https://agentskills.io/specification). One explicitly configured, canonical absolute Engine-local root; only its immediate child directories, each containing exactly named `SKILL.md`. No recursive root search, ambient home/workspace scanning, remote installation, resources inventory or resource reads.

- Names: 1–64 ASCII lowercase letters/digits with single intervening hyphens; match directory exactly. Unicode names are outside this conservative subset. Unicode descriptions/body are supported with fatal UTF-8 decoding; control and bidi override/isolate characters in metadata are rejected.
- Required `name` and nonblank `description` (at most 1,024 UTF-16 units, also at most 1,024 code points). Description explains when to use the workflow.
- Optional `license` and `compatibility` string fields are accepted, validated and discarded from discovery output. Compatibility is nonblank and at most 500 UTF-16 units. These are descriptive; they never cause environment setup or license-file access.
- YAML subset: UTF-8 without BOM, exact `---` delimiters on separate lines, LF or CRLF, top-level unique keys, plain unambiguous strings, single quotes with doubled-quote escapes, JSON-compatible double-quoted strings, simple `>`/`>-`/`|`/`|-` blocks with exactly two-space indentation and no blank paragraphs. Comments on their own unindented lines and blank lines between fields are allowed. No inline comments, multiline quoted scalars, nested mappings/sequences, complex keys, tags, anchors/aliases, implicit booleans/numbers/null or YAML directives. Unsupported syntax is rejected, never repaired or evaluated.
- `metadata`, experimental `allowed-tools`, and unknown fields report `unsupported_metadata` and make that Skill unavailable. Wivyn does not interpret `allowed-tools` as authority. This is deliberately a subset, not a complete YAML implementation or full specification conformance claim.
- Body is returned as untrusted Markdown text on demand. References to scripts, assets, URLs or other files are inert. No execution or fetching occurs. Relative resource resolution is not implemented.

Example:

```text
skills-root/
  meeting-notes/
    SKILL.md
```

```yaml
---
name: meeting-notes
description: >-
  Organize meeting notes into decisions and follow-ups
  when the user asks to summarize a meeting.
license: MIT
---
Use only content supplied by the user. Ask before sending anything.
```

## Disclosure and enablement

`loader.list()` is the owner-facing bounded discovery result, including disabled valid metadata, ordinal errors and `truncated`. New or changed files default disabled. `loader.setEnabled(id, boolean)` is Engine/owner management only; there is no enablement tool. Save must commit before it resolves. Saves are serialized within one loader; use one loader per settings port/Engine. Missing, unreadable or malformed `SKILL.md` does not hide other valid entries. Errors reveal fixed codes and bounded ordinal positions, never raw OS errors, absolute paths or malformed frontmatter.

The model receives only enabled name/description/id JSON in a native prompt section. `skills_list` returns enabled bounded metadata, without error details or disabled entries. `skills_read({id})` performs current discovery, checks persisted enablement, reads the selected body, rechecks file identity and enablement, and returns `untrusted: true`. All native tools use `prepareArguments` before upstream coercion, exact allowlisted arguments, `callers: ['model']` and `replay: 'safe'`. No hooks, tasks, nested tool execution, environment adapters, filesystem writes or tool installation are provided. Existing `modelTools` restrictions still apply.

Identity hashes canonical root path/device/inode, relative directory, file device/inode/size/mtime/ctime and validated header. Replacing or editing a file invalidates prior enablement; the old id is unavailable and the new id defaults disabled. Enablement records do not grant access outside the configured Skills root. Reverting a changed file is not an identity recovery guarantee. Stale ids can be disabled explicitly; at most 32 enabled ids are retained and no settings are silently evicted.

## Integrator instructions (shared files belong to D)

1. Resolve the owner-configured local Skills root to its canonical path before `createSkillsLoader`. Require stable user-controlled local storage, disjoint from Engine data and from workspace grants; no renderer/model-selected arbitrary roots. Linux/macOS only. Missing configuration means do not install the extension. Missing or invalid configured roots fail closed.
2. Establish the private transport/history policy **before Harness resume or provider dispatch**. Reject HTTP diagnostics whenever Skills are configured or the database has prior Skills context/settings. `SkillSettingsDoc` presence persists after disabling all Skills and can help bind a sticky marker; configuration/metadata-only disclosure also needs a sticky Engine-owned private-history marker before model preparation. Current HTTP cannot know about this standalone module. Removing configuration must not declassify retained Skill-derived history. This branch does not modify existing HTTP/privacy code.
3. Install `createSkillsExtension(readPort)` in the existing registry before `Harness.open`, using a forwarding port if needed. After open, create `createSkillSettingsPort(harness)` and then `await createSkillsLoader(canonicalRoot, settingsPort)`. Bind the forwarding port **before** any root configuration/model preparation or `resume()`. Only one existing Harness/SQLite owns this Session document; no new DB or direct SQL edits.
4. Select `wivyn.skills` alongside the existing extensions for every authorized user conversation. Keep existing memory and workspace extensions. Never register tools named by metadata or grant shell/network/workspace access from prose.
5. Add private, strict owner enable/disable IPC and optional UI separately. Validate sender/frame/payload; never expose these operations through HTTP or model tools. Default-off skills and disclosure that loaded instructions can reach the configured provider must be visible. Historical committed results remain in private native history after disable/removal.
6. Add the canonical contracts to shared package exports and replace this slice's relative contracts imports with the shared package path when wiring production compilation. The current shared engine build uses explicit entrypoints, so it intentionally does not emit this unconnected module. Typecheck covers it; the evidence includes a separate compilation check. Add `apps/engine/src/skills/*.test.ts` to the default test script/CI; its current explicit glob excludes new Skills folders. Both changes are reserved to D by #43.
7. Update shared STATUS/ARCHITECTURE/SECURITY/CONTRACTS and implement actual Electron Skills acceptance, including restart, private-history and adversarial cases. Existing Electron tests here demonstrate regressions only, not a Skills Desktop journey.

Minimal ordering sketch (integration code, not installed here):

```ts
let loader: SkillsLoader | undefined;
const requireLoader = () => {
  if (!loader) throw new SkillError('skill_unavailable');
  return loader;
};
registry.install(createSkillsExtension({
  list: signal => requireLoader().list(signal),
  read: (id, signal) => requireLoader().read(id, signal),
}));
// Open existing Harness using registry; establish sticky private-history policy.
loader = await createSkillsLoader(canonicalSkillsRoot, createSkillSettingsPort(harness));
// Configure authorized conversations; only then resume existing Harness.
```

## Bounds and security limits

| Resource | Bound |
| --- | --- |
| Root enumeration | 128 visited entries including denied names; no recursive traversal |
| Returned skills / discovery errors | 32 / 16; explicit truncated flag |
| Metadata payload | 24,000 serialized UTF-8 bytes; oversized aggregate stops discovery |
| Frontmatter / entire file | 8,192 / 16,384 physical bytes |
| Instruction budget | Entire file <=16,384 UTF-8 bytes, a conservative <=16,384 byte-token budget; no tokenizer-specific estimate |
| Metadata I/O | At most 8,193 bytes per candidate, in 256-byte chunks; a final chunk may contain ignored body bytes; body is not decoded or returned during discovery |
| Native output | 65,536 serialized UTF-8 bytes; oversized JSON fails rather than truncating instructions |
| Deadline / cancellation | 2 seconds per loader operation, cooperatively checked between filesystem operations; extension waiting additionally bounded by timer/AbortSignal |
| Settings | Strict v1 document, <=32 distinct enabled SHA-256 ids; corrupt data is never reset |

Filesystem roots and every accessed child/file are canonical-checked; symbolic links, multiply linked files, nonregular files, hidden names and credential-like names are denied. File reads use `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`, descriptor identity/link validation and post-read identity checks. No arbitrary path/resource read API exists. Caller-supplied ids must be 64 lowercase hex digits.

Portable Node does not expose complete descriptor-relative `openat` traversal. These checks do **not** isolate hostile concurrent local writers, ancestor swaps reversed between checks, mount changes or network/special filesystem stalls. Root changes and ordinary file replacement are tested; the supported boundary is stable, owner-controlled local trees. Timers stop waiting but do not interrupt an already blocked filesystem call or injected port; read-only late operations may finish. Repeated model calls have independent bounds, not a global conversation cost quota. Name policy is not content-based secret detection; owner-installed instructions can contain private text. Untrusted-context marking is guidance against prompt injection, not a proof of model obedience. Existing independent tool authorization is the enforced authority boundary.

## Verification

From repository root:

```sh
pnpm exec tsx --conditions=development --test apps/engine/src/skills/*.test.ts
pnpm typecheck
pnpm build
pnpm test
pnpm smoke
pnpm bundle-check
node scripts/check-docs.mjs
pnpm e2e:isolated
```

Native tests use Pi Durable/Pi AI/Chord **1.2.0**, actual Engine-owned SQLite and a synthetic offline HTTP streaming provider. No real credentials/provider data are used. Tests cover progressive disclosure, strict arguments, modelTools guard, script/permission escalation denial, current disabled state during interrupted ToolTask recovery, committed-result reuse, and durable settings across actual Harness close/reopen. Loader tests cover valid/invalid metadata, unsupported optional fields, duplicate claims/keys, missing files, traversal, symlinks/hardlinks, root replacement, changed files, UTF-8/body isolation, bounds, cancellation, settings failure/corruption and serialized owner updates.

Future extensions: broader YAML/spec syntax after audited parsing support, safe resource reads under the same root policy, explicit private management UI, OS-enforced traversal isolation. Remote installation, marketplace, auto-authoring and script execution require separate scope and policy. See [verification evidence](../../../../docs/evidence/p1-004b/README.md).

## Issue #89: explicit owner inspection through the same loader

The existing private Agent now exposes `capabilities.readSkill(id)` for the
Desktop instruction viewer. Strict v9 `skill_instructions_get` delegates directly
to this loader's unchanged `read(id)`; inspection never invokes `skills_read` as a
ToolTask or changes native settings. The same enabled identity, canonical path,
fatal UTF-8/control checks, normalization/frontmatter removal, 16,384-byte physical
file limit and post-read revalidation apply. Disabled/replaced identities have no
owner bypass. Only the canonical metadata and instruction DTO cross IPC; failures
collapse to fixed safe codes. One explicit open/retry owns each body read; discovery
remains metadata-only. Current local instructions do not establish what an earlier
model saw. See the [v9 contract](../../../../docs/CONTRACTS.md#private-skill-instruction-inspection-v9-issue-89)
and [acceptance record](../../../../docs/evidence/issue-89/README.md).
