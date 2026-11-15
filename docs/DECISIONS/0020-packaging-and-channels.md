# ADR-0020: Self-contained macOS bundles, isolated channels and no plugin bundles

Status: accepted, 2026-11-13 (accepted with WIVYN-105). Resolves the Node bundling, code signing and personal release questions left open in [ADR-0019](0019-native-core.md), and amends storage paths in [ADR-0018](0018-hiraeth-memory.md) and [CONFIGURATION](../CONFIGURATION.md).

> **Amended**, 2026-11-14 (WIVYN-135, [ADR-0022](0022-mind.md)): §3 specifies the mind export exception, blank seeding and channel-local exploration sandbox. Implementation belongs to C3-5 and C3-3a.

## Context

Wivyn `0.1.0` is meant to run as the owner's daily production agent on their Mac, alongside a `Nightly` app built from `main` so the owner can develop Wivyn inside Stable `Wivyn.app` and exercise new changes in `Wivyn Nightly.app`. Wivyn remains strictly personal: built by and for one owner on macOS, never publicly distributed.

Today's native build ([ADR-0019](0019-native-core.md)) still runs as a checkout tool:

- `CoreCommand.development()` resolves `#filePath` back to `<repo>/apps/core/dist/main.js`, looks up `node` in `fnm` or `PATH`, and sets the core's working directory to the repository. Rebuilding `apps/core` or hitting a transient build failure while Wivyn edits Wivyn can break the running app or collide on `engine.lock`.
- `serve.ts` defaults `dataDirectory` to relative `data/` and implicitly loads `.env` from the current working directory; `runtime.ts` places per-instance module state (`processes/running.json`, `memory/index.sqlite`) under `home/modules/<name>`; `skills` scans `dirname(home)/.agents/skills`; and UI actions such as `SettingsStore.askForSkill()` hardcode `~/.wivyn/skills`. Even with separate app bundles, Nightly could mutate Stable's memory, configuration or running processes.
- GUI apps launched from Finder, Dock or Spotlight receive macOS launchd's minimal `PATH` (`/usr/bin:/bin:/usr/sbin:/sbin`), hiding `pnpm`, `git`, `fnm`, `swift` and stdio MCP servers unless developer tool paths are safely recovered.

Separately, mature multi-user coding agents (Claude Code, OpenAI Codex) package `skills/` and `.mcp.json` into declarative `plugin.json` bundles for marketplace distribution. Before `0.1.0`, we settle whether Wivyn needs a plugin bundle layer on top of [ADR-0019](0019-native-core.md)'s fixed core.

## Decision

### 1. Personal-only packaging, signing and staged installation

Wivyn is not notarized, wrapped in a DMG or connected to Sparkle or any update server. Repository scripts (`pnpm app:stable` and `pnpm app:nightly`) build, verify and install `/Applications/Wivyn.app` and `/Applications/Wivyn Nightly.app` locally on the owner's Mac.

- **Self-contained `.app` resources.** Release builds (`stable` and `nightly`) embed a SHA-256-verified macOS arm64 `node` `22.22.3` executable and a complete production ESM dependency closure inside `Contents/Resources/` (`@wivyn/core`, `@wivyn/protocol/dist`, `package.json` export maps, `@earendil-works/pi-ai` static model JSON catalogues and lazy-loaded provider adapters/SDKs). No symlink inside `.app` may point to the git checkout or an external `pnpm` store, and every lazy import must work from a read-only bundle.
- **Stable code signing.** Local builds use a configured Apple Development team and signing identity so macOS TCC directory grants and notification permissions keep a stable designated requirement across reinstalls. Signing runs inside-out (nested Mach-O binaries such as `node` first, then the outer `.app`) and is checked with `codesign --verify --deep --strict`. Ad-hoc signing (`codesign -s -`) remains available only as an explicit fallback when no development certificate is present, and makes no promise that TCC or notification grants survive overwrite installs.
- **Safe staged install.** Because ESM provider adapters load lazily at run time, overwriting a live `.app` in place is forbidden. The installer acquires an install lock for the target channel, verifies that both the target app and its core child process have exited, stages and verifies the new `.app` in the same filesystem as `/Applications`, and swaps it atomically while keeping rollback on failure. Building or installing `Nightly` never stops, restarts or touches `Stable`.

### 2. Four runtime identities and full physical isolation

Every build and launch resolves exactly one channel identity (`stable`, `nightly`, `dev` or `uitest`), which determines its bundle identifier, app name, icon treatment, `UserDefaults` domain, default `home` and default `dataDirectory`:

| Channel | Product | Bundle identifier | Default `home` (`WIVYN_HOME`) | Default `dataDirectory` (`WIVYN_DATA_DIRECTORY`) |
| --- | --- | --- | --- | --- |
| `stable` | `Wivyn.app` | `app.wivyn.Wivyn` | `~/.wivyn` | `~/Library/Application Support/Wivyn` |
| `nightly` | `Wivyn Nightly.app` | `app.wivyn.Wivyn.nightly` | `~/.wivyn-nightly` | `~/Library/Application Support/Wivyn Nightly` |
| `dev` | Xcode Debug (`Wivyn Dev`) | `app.wivyn.Wivyn.dev` | `~/.wivyn-dev` | `<repo>/data` |
| `uitest` | `cua-driver` GUI smoke (`UITest`) | `app.wivyn.Wivyn.uitest` | temporary directory per run | temporary directory per run |

- **Path validation and exclusive locks.** Explicit `WIVYN_HOME` and `WIVYN_DATA_DIRECTORY` override the channel defaults (preserving test harnesses), but still pass canonical validation that resolves existing parent directories via `realpath` before creation: `home` and `dataDirectory` must be absolute, distinct and non-nesting, and none of the four roots of `stable` and `nightly` may coincide, contain one another or alias through symlinks. Both `dataDirectory` and `home` take exclusive locks (`engine.lock` and `home.lock`) tied to verified process identity (process start time / command, never bare PID existence), so two live cores cannot concurrently write the same `home` even when given different `dataDirectory` paths.
- **No cross-channel hardcodes or implicit scans.** Every UI prompt, helper text, settings action and module path derives from the active channel's `home`. `skills` reads only `<home>/skills` for global skills plus the bound project's `.agents/skills` and `.wivyn/skills`, dropping `dirname(home)/.agents/skills` so `~/.wivyn-nightly` never reaches out to `~/.agents/skills`. `Nightly` carries a restrained night-silver icon variant and shows its channel, version and paths in Settings so the two apps cannot be confused in the Dock or on screen.
- **Honest isolation boundary.** Full physical isolation guarantees separation of all files and state owned by Wivyn (`home` files, `UserDefaults`, SQLite databases, locks, indexes and managed background-process records). Project source repositories, host developer toolchains, and external stateful MCP servers explicitly configured by the owner are intentionally shared external resources; duplicating `mcp.json` does not isolate an external server's backend state, and ungated shell execution on the owner's Mac remains unchanged ([ADR-0014](0014-v2-architecture.md)).

### 3. Separating `home` assets from `dataDirectory` state, migration and `nightly:seed`

- **`home` vs. `dataDirectory`.** `home` holds Skills and configuration assets (`skills/`, `config.json`, `mcp.json`, `web.json`, `projects.json`). Identity and mind state belong to the core-owned module databases in [ADR-0022](0022-mind.md); the former identity and memory files and directories are outside the seed whitelist. Instance-coupled module state moves from `home/modules/<name>` to `dataDirectory/modules/<name>`: `processes/running.json`, `memory/index.sqlite`, `conversations/waiting`, and turn file-change blobs. `<dataDirectory>/sandbox/<curiosity-id>/` is exploration state under the channel's data directory, with the same physical isolation as module state.
- **One-time migration of existing checkout conversations (owner decision, 2026-11-13).** Before `<repo>/data` becomes `dev`-only, the existing daily `<repo>/data/wivyn.sqlite` is migrated once into `~/Library/Application Support/Wivyn/wivyn.sqlite` when Stable's data directory has no database yet and neither lock is held, staged and verified before commit, and recorded with a migration marker so history is neither silently dropped nor re-copied. FTS indexes rebuild in `dataDirectory/modules/memory`; any legacy `~/.wivyn/modules/processes/running.json` is cleaned up only after verifying process identity.
- **One-way snapshot (`pnpm nightly:seed`).** To test `Nightly` with configured providers and skills, `pnpm nightly:seed` acquires Nightly's exclusive `home` and `dataDirectory` locks and holds them through completion, copies only whitelisted `home` assets from `~/.wivyn` into a same-filesystem staging folder, verifies against concurrent source edits with bounded retry, and swaps `~/.wivyn-nightly` atomically (retaining the previous Nightly home on failure). It writes zero bytes to `~/.wivyn`; never copies the conversation database `wivyn.sqlite`, raw SQLite files or `-wal`/`-shm` sidecars, rebuildable indexes, locks or process tables; forbids cross-channel symlinks or hard links; sets `0600` on private files, `0700` on directories and `0700` on executable skill scripts; and rewrites or flags any `mcp.json` `cwd`/`args`/`env` paths that still point into `~/.wivyn`.

- **Mind snapshot exception.** The default seed additionally exports `memory/memory.sqlite`, `emotion/emotion.sqlite`, `self/self.sqlite`, and finally `pulse/pulse.sqlite`, from Stable's `dataDirectory/modules` into Nightly's corresponding module directories. Open each source read-only and use `VACUUM INTO` to produce a consistent single-file snapshot; do not copy live database files or use stepwise `backup()`. WIVYN-125 verified that `VACUUM INTO` completes while a separate WAL writer continues, whereas stepwise backup can restart indefinitely. Exporting the changeset log last ensures its sequence is at least as recent as any participant's applied sequence; Nightly replays the missing log tail on first open so all four databases converge. Stable need not stop writing.
- **Manifest and imported runtime state.** Write a manifest containing the source channel, exported log sequence, each database's applied sequence and schema version. Check it before opening the snapshot. Clear `jobs`, `watermarks`, `injections`, `workspace` and `budget` in the destination; these are instance runtime state. The conversation database remains excluded, so exported evidence retains quotations but cannot navigate to absent source conversations. The source is never modified, and there is no path from Nightly back to Stable.
- **Blank seed.** `pnpm nightly:seed --blank` skips mind export and starts Nightly with empty mind databases, without retaining a previous mind. Only the configuration and Skills whitelist is seeded. The removed identity and memory architecture has no import, backup or compatibility path.

### 4. Clean Release launch environment and versioning

- **Launch environment.** Release apps invoke the bundled `node` by absolute path, strip inherited `NODE_OPTIONS` and `NODE_PATH`, never auto-load `.env` from the current working directory (`serve.ts` loads `.env` only in explicit development/CLI runs), and set the core process's own CWD to `dataDirectory` rather than the checkout or read-only `Resources`. Conversation tools continue to execute in the conversation's bound project `cwd` (or the user's home directory when unbound).
- **Bounded login-shell `PATH` recovery.** On GUI launches (`stable` and `nightly`), the app asynchronously runs `$SHELL -ilc` in a dedicated process group with strict byte caps and random framing markers to extract only a narrow whitelist (`PATH`, `SSH_AUTH_SOCK` and locale). On timeout or failure it kills the entire probe process group and falls back to deterministic paths (`/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`). It never imports full shell environments, ambient provider keys or `WIVYN_*` channel overrides, and never writes probe output to core stdio.
- **Version fields.** Bundle metadata separates `CFBundleShortVersionString` (`0.1.0`), Apple-compliant monotonic numeric `CFBundleVersion`, `WivynChannel`, `WivynGitSHA`, and human-readable display version (`0.1.0` for Stable, `0.1.0-nightly.<YYYYMMDD>.<short-sha>` for Nightly).

### 5. No plugin bundle layer

Claude Code and Codex define declarative `plugin.json` bundles (`skills/` + `.mcp.json` + scripts) to solve multi-user marketplace distribution and bulk tool toggling. Wivyn has one user, loads Skill bodies on demand, exposes MCP tools lazily through `tool_search`, and evolves its own core directly through the Stable → Nightly self-hosting loop. Wivyn therefore adds neither a runtime plugin host ([ADR-0019](0019-native-core.md)) nor a `plugin.json` bundle manager. If the owner wants to adopt an external community plugin repository, a plain Skill can unpack its `skills/` and `.mcp.json` entries into the active `home` without core machinery.

## Consequences

- `Stable` (`Wivyn.app`) and `Nightly` (`Wivyn Nightly.app`) can run side by side on the owner's Mac with zero shared mutable Wivyn state, letting Stable safely edit, build, test and reinstall Nightly.
- Existing conversations in `<repo>/data/wivyn.sqlite` carry over once to `~/Library/Application Support/Wivyn/wivyn.sqlite`; thereafter `<repo>/data` belongs strictly to `dev`.
- Module runtime directories live under `dataDirectory/modules/<name>`, keeping `~/.wivyn` for configuration and Skills, with mind truth in module databases.
- Every future module (`task`, `changes`, `rewind`, notifications) builds on channel-isolated `dataDirectory` state from the start.
- Review if Wivyn is ever distributed to machines outside the owner's Apple Development team.

## Mind seed implementation blocker (WIVYN-169)

The required crashed-WAL probe now runs in `seed-wal.test.ts`, entirely in temporary source/target directories. On Node 22.22.3 after a real SIGKILL, a read-only `VACUUM INTO` completes and exports valid committed rows, but rebuilding the WAL index changes the source `-shm` bytes and mtime. The main SQLite file and WAL remain unchanged. An initial standalone sample took 0.630 ms; this is one tiny fixture, not a throughput measurement.

Consequently a read-only connection alone does not establish the required zero-write source guarantee. The existing home-assets seed is unchanged; default mind export, manifest/import cleanup, destination backup and `--blank` are not implemented. WIVYN-169 stays In Progress pending a coherent export design that handles crashed WAL without touching any source file. Do not treat successful SQLite export or intact main-file hashes as proof that the whole source directory was untouched. No real Stable or Nightly directory was used in this probe.
