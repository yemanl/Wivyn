# Security and privacy baseline

Wivyn is a native macOS app for one owner on their own Mac ([ADR-0019](DECISIONS/0019-native-core.md)). The agent is not gated ([ADR-0014](DECISIONS/0014-v2-architecture.md)): writes, shell commands, network access and tool use run with the owner's permissions and need no approval. This page records the boundaries that do hold, and what is deliberately left open. No production-security claims.

## Threat model

Model output, websites, project files, downloaded documents, Skills and tool results may carry hostile instructions, and the agent acts on the owner's files, shell and network. Wivyn does not try to contain the agent. It keeps the owner's secrets and private data out of places they should not reach (the app, logs, Git, other channels) and keeps one channel's data from corrupting another's.

## Processes and the protocol

- The SwiftUI app starts one core process (`apps/core`, Node 22 with Pi Durable) and talks to it only over the core's stdin and stdout, as NDJSON calls, replies and events ([PROTOCOL](PROTOCOL.md)). There is no network listener and no client authentication beyond that parent-child pipe: it is a same-user, single-machine design.
- The runtime checks every call against the named module's contract and every reply against its schema. A call line is at most `WIRE_LIMITS.callBytes` (about 19 MB), a reply 16,000,000 bytes and an event 1,000,000 bytes. A failure crosses the channel only as its code; messages and stacks stay in the core.
- Only the core opens and writes the SQLite database. The app never reads the database or provider secrets and never depends on Pi Durable.
- Model output and Markdown are untrusted text in the app.

## Channels and data directories

- Four channels (`stable`, `nightly`, `dev`, `uitest`) each have their own bundle ID, `WIVYN_HOME` and data directory ([ADR-0020](DECISIONS/0020-packaging-and-channels.md), [CONFIGURATION](CONFIGURATION.md#runtime-channels-and-nightlyseed-wivyn-106)). `nightly`, `dev` and `uitest` refuse paths that equal, nest inside or symlink-alias Stable's roots; `uitest` refuses to start without explicit paths. `stable`, `nightly` and `uitest` never load a `.env` from the working directory.
- `WIVYN_HOME` (`home.lock`) and the data directory (`engine.lock`) each take an exclusive directory lock recording `{ pid, startedAt }`. A leftover lock is reclaimed only when its owner process is provably gone or its PID reused (checked with `ps -o etime=`); a lock without `startedAt` is never reclaimed.
- `pnpm nightly:seed` copies Stable's home into Nightly's one way, under Nightly's locks, refusing symlinks and hard links; it never writes to Stable.
- Stable's data lives in `~/Library/Application Support/Wivyn`. The `dev` channel defaults its data directory to `<repo>/data`, which `.gitignore` keeps out of commits; `.gitignore` is defense in depth, not enforcement.

## Packaged app

- `pnpm app:stable` / `pnpm app:nightly` bundle a pinned Node binary, checked by SHA-256 and as an arm64 Mach-O, refuse bundle symlinks that point outside the bundle, sign inside-out with the local Apple Development identity and install atomically under the target channel's install, engine and home locks. Installing one channel never touches another, and an install is refused while that channel's app is running.
- The bundle is not notarized, and the app runs without the App Sandbox or hardened runtime; there are no entitlements. The bundle's own files are never written at run time.
- Launched from Finder or the Dock, the app recovers `PATH`, `SSH_AUTH_SOCK`, `LANG` and `LC_ALL` from the owner's login shell (`LoginEnvironment`): the probe runs in its own process group with stdin from `/dev/null`, is killed with its group after 2.5 s, reads at most 64 KB between random markers and imports no other variable — never API keys, `NODE_OPTIONS`, `NODE_PATH` or `WIVYN_*`.
- The global shortcut uses Carbon `RegisterEventHotKey` and needs no Accessibility or Input Monitoring permission. Notifications use the system's notification center and ask for authorization the first time one is worth posting.

## Secrets and private data

- Provider and web-search keys are saved in `<WIVYN_HOME>/config.json` and `web.json` as plain JSON with mode `0600`, or come from `WIVYN_MODEL_API_KEY` / `WIVYN_WEB_API_KEY`. Status replies never carry a key, and their schemas reject one. Keys are not in the macOS Keychain.
- Model requests refuse redirects (`redirect: 'error'`, including the Google adapter) and URLs with credentials, query strings or fragments. The configured provider receives conversation context.
- The database holds prompts, answers, tool output and failure records. It is not encrypted; keep it private. Snapshots exclude raw errors and provider diagnostics.
- Home and data files the core writes (memory, projects, MCP and web settings, change baselines, lock owners) are created with mode `0600` in `0700` directories.
- SQLite data, memories, keys, transcripts and traces stay out of Git.

## Conversations, subagents and rewind

- Conversation IDs are strict public UUIDs mapped by core-owned metadata to native handles; unknown IDs are refused. Archive is metadata, not deletion or provider-history erasure. Admission is idempotent by request ID, so a resend after a lost reply cannot duplicate a turn.
- `task` children are single-level conversations owned by their tool call; they are left out of `conversations.list` and session search. `explore` children can only read and search. While planning is on, tools that can change things are blocked, `task` is limited to `explore`, and the turn ends at `plan_ready`.
- Change tracking and rewind read files with `lstat` and `O_NOFOLLOW`, refuse symlinked paths and `.git`, lock files and the database, and keep baselines under per-turn and total byte quotas. Rewind restores through an idempotent journal, compares each file with its recorded post-state before touching it, and skips what it cannot prove: a file it never saw before the turn's first file-tool touch, or a path it cannot track. It undoes what the file tools wrote, not shell or background commands; a file first written after such a command in the same turn restores to what the write found, and the preview warns that command effects stay.

## Skills, MCP, web and Activity

- File Skills (`<WIVYN_HOME>/skills`, and a project's `.agents/skills` and `.wivyn/skills`) are untrusted instructions the model reads on demand. MCP servers in `mcp.json` are code the owner chose to run with the owner's permissions. Neither is sandboxed.
- `web_fetch` follows redirects and may reach loopback and private-network addresses; it has no SSRF filter, by the same choice that leaves the agent ungated.
- Activity projections omit reasoning, prompts, tool arguments and results, credentials, diagnostics and native handles; tool names pass only as well-formed identifiers. Visible assistant text is redacted for every provider and web-search key in effect — saved in `config.json` or `web.json` or from the environment, refreshed when Settings saves new ones — and for obvious path, URL and key patterns. Redaction is defense in depth, not secret detection.

## History

Earlier versions of this page described the Electron renderer boundary, the loopback HTTP adapter, tool approval gates and the Docker/Xvfb E2E runner. Those went with [ADR-0014](DECISIONS/0014-v2-architecture.md) and [ADR-0019](DECISIONS/0019-native-core.md); Git history keeps them.
