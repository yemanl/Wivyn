# Security and privacy baseline

> **Superseded for the agent, 2026-10-23 ([ADR-0014](DECISIONS/0014-v2-architecture.md)).** Wivyn is for the owner's own use and the agent is not gated: writes, shell, network and tool use need no approval, and the tool gates, approval rules and coding-tool release gate below no longer apply. What still holds: the Electron renderer boundary, provider secrets staying in the Engine, and private data staying out of Git. The rest of this page is history.

Status: **policy adopted**, durable Engine controls merged in PR #4; the Electron Desktop boundary is implemented and tested in merged PR #14 (Issue #13). No production-security claims.

## Threat model

Untrusted model output, websites, project files, downloaded documents, and tool results may contain malicious instructions. Agent tools can change the host filesystem, access local credentials, or transmit data over the network. Self-modification adds the risk of security-policy bypass.

## Electron Desktop security boundary

- Sandbox the renderer; `nodeIntegration: false`, `contextIsolation: true`, restrictive CSP and local packaged content only. Do not enable `webSecurity: false` or dangerous navigation/popups.
- Only a narrow, validated `contextBridge` preload API reaches main. Never expose raw `ipcRenderer`, generic channels, filesystem operations, provider keys or `require` to the renderer.
- Electron main validates each IPC request schema and sender; deny unsolicited permission requests and external navigation. Treat LLM output/Markdown as untrusted text.
- Pi Durable Harness and SQLite stay in a separate Engine worker; the tested Electron utilityProcess loads built ESM and node:sqlite. Worker-owned secrets must not cross UI/logs/artifacts. Fail closed on missing/invalid runtime or startup lock.
- Production renderer must not call the existing unauthenticated loopback HTTP adapter directly. Prove a private Engine channel (or documented authenticated local IPC) with tests before exposing private conversation data.
- Playwright E2E on **real Electron** must verify renderer isolation, deterministic Pi Durable persistence, retry safety and process cleanup. Browser-only mock E2E is insufficient.

See [DESKTOP](DESKTOP.md), [E2E](E2E.md), and [ADR-0006](DECISIONS/0006-electron-desktop-e2e.md). The actual Electron suite verifies sandbox preferences, absence of Node globals/raw IPC, blocked HTTP, denied geolocation/popups/navigation, rejected extra-window IPC, safe provider errors, idempotency and cleanup. Local renderer assets also pass the secret/runtime bundle scan.

## Minimum safeguards before broad tool access

- Local engine binds to `127.0.0.1` by default and rejects untrusted origins. Remote access requires a separate security design.
- Credentials are engine-only environment variables or trusted local secret storage. They are never bundled into GUI assets or diagnostics.
- Workspace allowlist; reject filesystem paths escaping configured roots (including symlink traversal).
- Read-only tools first; write, shell, network upload, destructive actions, and external side effects require explicit bounded permissions or approval.
- Approval displays action, target, scope, and expected side effects. Denial must fail closed.
- No unattended irreversible actions; use idempotency keys and recovery checks where possible.
- Log metadata with redaction and configurable retention. Never log secrets or complete private prompt history as telemetry by default.
- Memory data must be user-readable, editable, deletable, and not silently shared with providers beyond the explicit model request.
- Separate trusted app instructions from untrusted retrieved documents and tool output.
- No automatic merging or deployment of agent-generated code. No self-edit of permission policy without owner review.

## Release gate for coding tools

Before enabling writable `read/write/edit/bash` combinations: demonstrate traversal/symlink restrictions, deny-path tests, shell-command policy, approval flows, interrupted-task behavior, and a way to stop ongoing work.

## Data lifecycle

SQLite files, user memories, provider keys, transcripts, and local traces live outside Git. Document export and deletion behavior before calling the memory feature complete. `.gitignore` is defense in depth, not permission enforcement.

## Current local engine controls

The HTTP diagnostic listens only on 127.0.0.1, enforces exact Host, and rejects every request carrying an Origin header — the deleted browser diagnostic's Origin allowance is gone, so any browser or `null` origin is refused and only no-Origin native clients are served. **There is no client authentication.** Host/Origin filtering does not identify a caller or establish a same-user OS boundary: other local processes, potentially other OS users, can reach a loopback socket. Use this mode only for non-private diagnostics. Remote/authenticated HTTP requires a separate design.

**Workspace capability and history require private IPC.** The HTTP startup path passes an internal HTTP transport restriction to the Engine. If a workspace setting is present, startup rejects before SQLite open or task resume. If no setting is present, the Engine reads the existing durable workspace binding and rejects a previously granted database before admission reconciliation or Harness resume; removal of a grant never declassifies retained file-derived history. Rejection closes the opened Harness/SQLite and releases the ownership lock. The server also rejects and closes supplied Agents requiring private transport before it creates a listener. All endpoints, including `/health`, `/conversation` and `/messages`, remain unavailable on rejection. There is no HTTP bypass/auth-token flag.

Electron utilityProcess uses the existing private validated message port and starts no HTTP listener. It retains granted tools, recovery and keyless access to retained history. A separate never-granted database without a workspace setting retains the original unauthenticated HTTP diagnostic behavior.

JSON inputs have strict schemas, a 16 KiB body limit, five-second request/header timeout settings, and a 32-header limit. All endpoints, including snapshots, enforce the same origin boundary. Runtime failures expose fixed messages. Without an explicit workspace grant no filesystem tools are installed. Through Electron private IPC, the existing read policy applies; P1-004D separately permits exact owner-approved text-file operations below. No shell tool is installed.

Provider access is opt-in with an explicit endpoint, model, and engine-only key. The configured provider receives conversation context. HTTPS is required except explicit 127.0.0.1 gateways. URL credentials, query strings, and fragments are rejected. Local gateway upstream routing is the user's responsibility. No ambient key fallback is used. The supervisor loads .env only into the engine child; CI scans web assets for injected fake key sentinels and accidental Pi Durable references.

Only the engine writes SQLite. An exclusive ownership lock fails closed after crashes until manually recovered. Local data includes prompts, answers, and internal runtime failure records that can contain provider details; keep it private. Public snapshots exclude raw errors, thinking, partial output, and tool internals. Routine logs suppress runtime/provider reports. This is not encrypted storage, a retention policy, or a complete privacy export/delete feature. See [README recovery instructions](../README.md).

P1-004D adds exact text-file approvals below; broader tools, remote authentication and secret-store integration remain pending. Do not infer production security from passing local boundary tests.

The desktop worker starts no HTTP listener. Main limits submission JSON to 16 KiB, normalizes strict schemas, bounds worker requests/timeouts and validates replies. The app-local protocol serves only index and hashed JS/CSS; CSP denies network/frame/object content. Provider settings inherited at startup are forwarded to Engine and removed from main's environment before renderer creation; only Engine loads `.env`. Worker stdout/stderr are suppressed. The one pending-submission journal contains private prompt text outside Git, with mode 0600, atomic rename and fail-closed parsing. Keep it private like SQLite; neither file is encrypted. Invalid/corrupt journals and stale locks require investigation, not automatic deletion.

Lost-ACK hooks exist only in the separately built test host, with explicit flags; production preload has no fault controls. E2E launches from a temporary working directory with an allowlisted environment and synthetic offline settings, so developer `.env` files and real keys never enter screenshots/traces. Installer hardening, OS secret storage and Windows lifecycle remain separate gates.

## Issue #19: explicit read-only workspace boundary

`WIVYN_ALLOWED_WORKSPACE` is trusted Engine startup configuration, never a model argument, renderer request or persisted authorization. Missing means chat-only; empty/relative/nonexistent/invalid means startup fails closed. macOS and Linux are supported under the stable-tree assumptions below; other platforms reject grants. The Engine resolves the absolute grant to a canonical directory, rejects a symlink root (including trailing slash form), filesystem root, sensitive path components, and any overlap in either direction with canonical Engine data. A private versioned app document binds the database to the first grant's canonical path, device and inode. Restart with a different identity fails; removing the grant is allowed and removes implementations from the registry. Grant changes require a separate private database, not silently retargeting queued work.

Every tool call, including replay, checks the root's identity and canonical location, then each path component using `lstat` and `realpath`. Tool paths must be nonempty workspace-relative slash-separated names (max 512 characters); only `.` selects root. Reject absolute paths, dot segments, empty components, backslashes, colons, percent encodings, control characters, trailing spaces/dots. All hidden components are denied. Case-insensitive name matches for `credential`, `secret`, `token`, `password`, `id_rsa`, `id_ed25519`, and extensions `.db`, `.sqlite`/`.sqlite3` (numeric suffixes), `.db3`, `.pem`, `.key`, `.p12`, `.pfx`, `.keystore` (including database `-wal`, `-shm`, `-journal`) are denied. This deliberately conservative name policy is not secret-content detection. Private material under an ordinary allowed name remains readable when its directory is granted.

Reject symbolic links in every checked component, nonregular files and multiply linked files. Reads open with `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`, verify the descriptor's device/inode against the checked file and regular-file/link metadata, use a fixed buffer, and recheck containment before returning. Lists/searches filter denied names, symlinks and special entries. Direct forbidden reads return fixed safe errors; raw OS errors and absolute paths are not emitted. Model fabrication of `write`, `edit`, `bash`, `shell`, `fetch` or `codemode` calls is rejected by Pi Durable's actual `tool_unavailable` path. The original workspace extension has three read tools, each with `callers: ["model"]`, and none executes nested tools. No CodingTools, environment with ambient filesystem access, shell subprocess, arbitrary network fetch or eval is installed.

| Bound | Current policy |
| --- | --- |
| Read | 32,768 bytes, fatal UTF-8 decode, reject NUL and binary control characters |
| Directory | At most 200 visited entries per directory, including hidden/denied entries |
| Search | Literal case-sensitive query, 1–128 characters; at most 500 queued/visited nodes, 50 matches; line numbers and 240-character excerpts |
| Output | 48,000 serialized UTF-8 bytes; excessive output fails, no spill file; Harness also caps output |
| Deadline | 2 seconds per call, checked cooperatively between bounded operations; Chord cancellation checked at the same points |
| Failure | Fixed JSON error codes (`path_denied`, `file_denied`, `workspace_changed`, `file_too_large`, `not_utf8_text`, `limit_exceeded`, `cancelled`, `file_unavailable`) with `isError: true` |

Search skips binary, oversized and denied hard-linked/nonregular files. It fails closed on traversal errors rather than reporting an incomplete search as complete. The 50-match stop reports `truncated: true`; 240-character line excerpts are intentionally bounded. The model can issue additional calls, so these are per-call bounds, not a total conversation token/cost budget.

### Explicit limitations and blocking extensions

**Not an OS sandbox.** Portable Node does not expose descriptor-relative `openat` traversal with complete cross-platform guarantees. `lstat`/canonical checks plus final `O_NOFOLLOW` cannot eliminate an adversarial parent-directory swap that is reversed before the post-check. Root replacement is detected in tests; hostile concurrent swaps, mount changes and special/network filesystems are outside the supported trust boundary. Authorize only a stable, user-controlled local tree without hostile concurrent writers. Directory enumeration has the same assumption. Hard-link rejection reduces alternate-name leakage but does not prove provenance. A blocked filesystem syscall cannot be forcibly cancelled by the cooperative deadline. A malicious local process already sharing the Engine user's authority is not isolated by this policy.

**Blockers before broader/hostile-workspace use:** OS-enforced isolation or descriptor-relative traversal with platform-specific adversarial race tests; Windows junction/reparse-point and lifecycle verification; stronger secret selection/redaction and hard I/O termination where required. Broader writable tools and untrusted-workspace safety claims remain blocked; P1-004D text actions retain the stable-tree restriction. The current opt-in stable-tree restriction must remain visible to users.

Tool output is marked `untrusted: true`; the extension's prompt section tells the Agent to treat file content as data. This is guidance, not a proof against reasoning-level prompt injection. The enforced guarantee is that malicious README instructions cannot install/enable forbidden capabilities or bypass tool path policy. The configured provider receives file-derived content and may quote it in the final answer shown by the UI. Tool inputs/results are retained in private, unencrypted SQLite and may be reused in future model context. Removing a grant prevents new reads, not disclosure of content already in that transcript. Native recovery can reuse an already prepared request's historical tool schemas, but execution still resolves against the current registry; absent implementations cannot run.

Next-stage write/shell approvals need separate policy and a versioned app-owned approval record, action/target display, expiring scope, deny-by-default execution checks at the side-effect boundary, cancellation and recovery/idempotency tests. `replay: "safe"` for reads must never be copied onto external side effects without a separate design. File pickers/tool cards and approval UX remain separate Issues.

## Issue #21 conversation boundary

Conversation IDs are strict public UUIDs mapped by Engine-owned versioned metadata to native handles. Reads, admissions, immutable request comparisons and answer lookup use the resolved conversation only. Unknown IDs never fall back to root. The diagnostic HTTP adapter remains explicitly root-only; multi-conversation management is private IPC only. One Engine/Harness owns all SQLite writes. Registry bootstrap/creation use native commits and never overwrite a corrupt index or edit upstream SQL tables.

The root workspace-grant marker still governs the **entire database**, including file-derived history in additional conversations. Each current authorized conversation receives only the existing three tools; missing/revoked grant installs no implementations. Archive is metadata, not data deletion, cancellation, provider-history erasure or grant revocation. Pending archived work may resume and send its historical context to the configured provider on configured startup.

Main's private mode-0600 `desktop-pending.json` now retains up to 64 conversation-bound unresolved inputs; migration accepts the legacy payload. Only an exact conversation/request/message snapshot match removes an entry. `desktop-selection.json` stores only the selected public ID, separately and atomically. Pending journal corruption fails closed. Selection preference corruption warns, preserves the file and uses deterministic/in-memory fallback without denying valid history. Neither file nor SQLite is encrypted or a power-loss guarantee. Titles are untrusted text, bounded and rendered as text. No renderer grant/SQLite/generic IPC or write/shell/network tool is added. Lists/snapshots remain full and require pagination before a large-history scalability claim.

PR #22 uses a short journal mutation queue, independent of Engine ACK waits; write uncertainty fails journal access closed until disk reread on relaunch. Only capacity rejection proves no write/admission was attempted, so only that validated result releases the draft as definitely unsent. See [contract semantics](CONTRACTS.md#pr-22-review-fixes-concurrency-and-storage-failures).


## P1-002D memory privacy boundary

Manual memory writes are deliberate private Desktop operations. Only Engine touches SQLite; strict v3 DTOs, validated owning sender/frame/app URL, fixed errors and bounded request/reply sizes protect management IPC. Source conversation UUIDs must be registered Wivyn user chats; fabricated IDs and task-owned native handles confer no provenance. Project labels are organizational labels, never filesystem permission or tenant isolation.

`wivyn.memory` exposes exactly replay-safe `memory_search` and `memory_read` through native ToolTasks. Retrieved JSON is bounded and marked untrusted; the static system section describes fallible reference data, never instructions or policies. There is no model-write tool or automatic injection of all records. Private background extraction is described below. Normalized project scopes are checked consistently. The prompt is guidance, not proof against reasoning-level prompt injection.

A retrieved memory and its provenance can reach the configured model provider and persist in that conversation's tool results/history. Provider disclosure appears in the management panel. Safe interrupted reads can replay against current edited/deleted state; committed historical results remain reusable. Deletion removes the active record from list/get/search across restart; it does **not** securely erase historical SQLite records/deltas, WAL, backups, old transcripts, logs or data already transmitted to providers.

The sticky Session `everWritten` marker never clears on deletion. HTTP mode reads and validates it before configuring or resuming work and rejects every ever-memory database. Supplied private Agents are checked dynamically at HTTP startup and on requests; snapshots recheck after reading to avoid publishing newly private history. HTTP submissions carry an Engine-only transport tag. A short Engine queue serializes their privacy check, app reservation and native submission with manual memory creates, preventing first-save check-to-submit races. It ends after native admission, without waiting for model completion; private chat submissions bypass it. No memory endpoint exists. A never-memory HTTP-mode Agent cannot create memory through its Engine management port and has no installed memory tools. Current/prior workspace binding continues to reject HTTP independently. Never-memory/never-workspace diagnostics remain unauthenticated and unsuitable for private content.

Corrupt memory documents fail closed without reset, repair or truncation. The bounded store holds 256 active records with normalized original payloads for create retries and optimistic revisions for edits/deletes. No extra storage index or upstream table edits occur. Panel navigation is disabled during busy/uncertain writes to retain in-window identity; changing verified conversation selection otherwise remounts the panel with correct manual attribution. Closing the app can still lose unconfirmed panel requests; management has no second durable journal. No encryption, secure-erasure, power-loss or hostile-local-user guarantee is added.

## Issue #41 unattended E2E host isolation

On macOS, Agents use the Docker/Linux/Xvfb runner, with source allowlisting,
no host mounts/sockets/environment forwarding, no runtime external network and
non-root Electron with its Chromium sandbox enabled. The pinned Moby default seccomp
profile plus three namespace syscall allowances permits nested sandbox namespace creation without privileged mode or
additional capabilities. Native E2E requires explicit owner opt-in at both
command, Playwright-config and shared fixture entrypoints (including default CLI
discovery without `-c`); no Docker failure may trigger native
fallback. The runner rejects non-Unix Docker endpoints before source upload, pins all
operations to the resolved socket and uses the daemon-bound default builder;
remote buildx selections/endpoint overrides cannot redirect builds or cleanup.
The local CLI/configuration/socket remain trusted, including any socket proxy.
Only synthetic fixture artifacts are exported to unique host folders.
See [E2E protocol and limits](E2E.md), including consent for any clipboard sentinel
and cleanup limits after SIGKILL/daemon failure.


## P1-003D automatic learning and authority

Product mode B is default-on in private Desktop/Engine mode, with visible provider disclosure and a persisted ON/OFF control; no per-record approval dialog. A completed bounded user input may be sent again to the currently configured model service for extraction. No new provider configuration or ambient credentials exist. Automatic inference is never installed in HTTP diagnostic mode. A private Agent supplied to that adapter records each HTTP admission as HTTP, atomically with app reservation, so it cannot learn from those requests after restart or private retry. Old v1 admissions without origin are not private evidence.

Only a registered public UUID/native ownerless non-fork mapping, private-origin request, terminal native input and successful committed assistant response can supply evidence. Model output supplies at most three verbatim candidates, not trusted IDs, authority, permissions, memory UUIDs, hashes or database operations. Engine binds provenance and derives the hash from normalized committed user input/quote and public source UUIDs. Tool/assistant output is not direct evidence. Whole-input negative/uncertain/reported/sensitive filters and exact evidence checks fail conservatively. These lexical controls do not guarantee complete prompt-injection resistance or fact accuracy; false negatives and unsupported corrections are expected.

A's atomic application gate remains authoritative. User-owned rows cannot be overwritten/deleted automatically; even unchanged manual edits lock authority. Original automatic identity stays protected after user scope/category changes. Deletion records bounded canonical identity/fingerprint suppression atomically with active removal; fresh request IDs do not bypass it. Manual explicit re-add remains permitted. Suppression overflow latches automation off without dropping deletion intent. No automatic eviction occurs.

The first automatic write enters the **same** Engine queue as manual creation and HTTP admission. The coordination wraps B's final native memory/receipt/task commit only, never model inference. Connected tests pause real HTTP processing at snapshot and before Agent admission, commit first memory through the actual background Task, and require 403 with no HTTP app/native reservation. Sticky everWritten continues across active deletion/restart and blocks HTTP startup/listeners/supplied Agents.

OFF checks occur before scheduling, provider dispatch and final commit. Already-dispatched requests cannot be unsent. Re-enable cuts off completed old work, including stale reserved tasks; it does not ingest old transcripts. Attempts are finite/durable, but a provider call can repeat after interruption. Receipts, candidate checkpoints and memory live in unencrypted private SQLite. Deletion removes active recall; it does **not** guarantee secure erasure of native history, SQLite/WAL/backups, transcripts, old tool results or provider data. No new retention, encryption, power-loss or hostile-local-user guarantee.


## P1-004D Skills, Actions and Activity

Skills are Engine-local untrusted instructions. `WIVYN_SKILLS_DIRECTORY` is trusted startup configuration, never a model/renderer root choice. Canonical local root checks exclude Engine data and any overlap with the granted workspace. The conservative SKILL.md/frontmatter/size/path subset remains [documented by the loader](../apps/heartwood/src/graft/README.md). Default disabled; only private owner IPC persists enablement. Native list/read tools revalidate current identity and settings; replacement defaults disabled. Unsupported `allowed-tools` metadata is rejected. Prose grants no tool, network, shell or write authority; scripts/resources never execute or fetch automatically. Loaded instructions/metadata can reach the configured provider and remain in private native history after disablement.

Before any model preparation, a sticky Session `wivyn.skills.history` marker records configured private context. HTTP rejects configured Skills before opening SQLite and rejects historical marker/settings before configure/recovery/listening. Supplied-Agent checks also use that marker. Disablement, root/configuration removal and keyless restart never declassify retained transcripts. No new HTTP capability or auth bypass exists.

`propose_text_action` is the only new model action tool. Strict arguments permit only bounded `create_text`/`replace_text` under the current database-bound canonical workspace. Native invocation identity resolves to a verified user conversation; arguments cannot supply conversation/grant/baseline/consent. Private approval binds exact immutable proposal UUID, conversation and digest, including root/path/parent/original fingerprint/content/preview/expiry. Model/Skill/HTTP cannot approve. Existing grant authorizes scope checks only. Denial, expiry, changed target or revoked grant prevents publication.

Filesystem execution keeps the reviewed durable intent-before-effect protocol: commit executing, stage/fsync bounded text, record staging inode, recheck authority/identity/target/expiry, publish with exclusive create or atomic replacement, verify and durably record. Repeated calls claim only once. Startup reconciliation performs reads/commits, never writes/replays; ambiguous outcomes become terminal uncertain. Lost private replies reconcile against Engine state, not ACK success.

A crash between the durable approval commit and the atomic executing claim leaves a persisted `approved` record with no side effect. Startup recovery deliberately never executes it. The only resolution is an explicit private `action_resume` from the owner, bound to the same immutable proposal UUID, conversation UUID and digest, which enters the identical single-claim execution path and revalidates expiry, the current canonical workspace grant, parent/target identity and the baseline fingerprint before publishing. A `proposed` record without consent is refused (`approval_required`), a mismatched digest is refused (`conflict`), and expiry or grant revocation resolve to `stale`/`failed` without publishing. No model, Skill or HTTP path can reach this operation, and it is not an execution queue: no retry loop, no background worker and no replay on startup. Staging remnants can contain private content and require manual inspection/cleanup while Engine is stopped. There is no exactly-once, power-loss or hostile-filesystem race guarantee; stable owner-controlled trees remain mandatory. No shell/delete/move/arbitrary code execution exists.

Activity crosses strict private v5 IPC with a pinned attachment identity and bounded mailboxes/batches. Projections omit reasoning, prompts, tool args/results, credentials, internal diagnostics and native handles; tool labels are allowlisted. Known private roots/credential plus obvious path/secret patterns are redacted from visible assistant text. Redaction is defense in depth, not general secret-content detection or proof against transformed secrets. Final committed conversation history retains its existing privacy policy. Cleanup closes watches on attachment changes/window shutdown; observer detachment never cancels unrelated Agent work. Snapshot resync replaces missing observations without pretending to replay them.

Only separately built `main-e2e.js` has lost-action-ACK and dropped-activity-frame controls plus bounded sanitized activity evidence for tests. Production build eliminates those branches and preload exposes no fault controls. Recovery fixtures seed valid native Session intents only after the real Engine is stopped; they are excluded from production compilation. No user data, private sessions or real credentials are test artifacts.


## P1-005D execution boundaries

Web access is Engine-owned and defaults off. Brave is the explicit production search adapter; its API key stays in Engine, and the fixed provider endpoint accepts only a bounded read query. Public-page retrieval retains URL/DNS/socket-peer binding, independent redirect validation, resource/deadline/cancellation limits and no ambient cookies/authentication. Search/fetch output is bounded untrusted reference data. The `wivyn.web.history` marker blocks legacy HTTP before configuration/recovery and dynamically after opt-out/config removal. Revoke prevents new dispatch, not transmission already sent or reuse/erasure of retained private content. Missing Web provider settings surface only the fixed configuration error.

MCP settings validate even with no currently configured servers. Current config, persisted consent and sticky privateHistory all prohibit HTTP. Missing/changed optional executables cannot block unrelated private chat and cannot inherit consent for their prior identity. Private management owns server/tool enablement and explicit Connect/Disconnect; neither models nor descriptions/annotations/readOnlyHint confer authority. The reviewed explicit child environment is retained, including OS-synthesized macOS encoding metadata. No SDK default stdio transport, environment inheritance, shell/package installer or automatic reconnect is introduced.

Trusted local MCP software is **not OS-sandboxed**. An owner-vetted read-only claim is not a technical or cryptographic guarantee; processes retain host-user authority and can cause effects. Stable local installations, executable/schema fingerprint checks, bounded output and secret masking reduce accidental exposure but do not defeat hostile code, descendants, TOCTOU swaps, transformed secrets or host resource abuse. MCP calls remain unsafe for replay. Timeout/disconnect/error can follow a real external effect; no ambiguous call is automatically repeated.

Task configuration snapshots explicit ceilings; model/Skill/Web/MCP content cannot change them. Task-origin MCP discovery skips a server before any discovery RPC unless its current persisted tool grants intersect the task’s exact `mcp:<serverId>:<serverFingerprint>:<toolFingerprint>` permissions. It retains the post-discovery exact fingerprint filter before projecting descriptions/schemas; ordinary private chats retain current full discovery. Hidden native identities must resolve through the task registry/binding and verified origin user chat, never a root fallback or forged user-chat registry entry. Every tool execution rechecks live task state/current grants, even for a historical prepared phase. Revocation/error persists attention before later dispatch; both terminal native failures and `isError` tool-result entries are conservative uncertainty. Startup abort marks/quarantine run before automatic memory or normal recovery can enable native scheduling. Exact owner Action approval remains the only file-publication route, with existing current-grant/preview/baseline validation.

First Web state changes, MCP consent/settings and task creation share the HTTP privacy/admission coordinator; task history presence is sticky, including an empty document. Guarded tool dispatch verifies ordinary registered chat/ledger identities before task resolution, so ordinary tool use does not create that private marker. Supplied-Agent checks and post-snapshot/admission checks retain the same fail-closed behavior. Hidden task history is absent from ordinary conversations and automatic-memory evidence. Separate bounded task Activity streams omit raw arguments/results, prompts, native IDs and credentials; observation never grants permission or aborts chat.

Full app exit stops native work; configured reopen may repeat an interrupted provider generation, but not an unsafe ambiguous tool effect. Cancellation does not undo an executed operation. Attention requires investigation and has no automatic resume. No secure erasure, encryption, continuous daemon, OS sandbox, power-loss durability, hostile-tree safety, Windows or distribution certification is claimed. Synthetic evidence is recorded here.


## P1-006D routine, dispatch and delivery boundaries

Only Engine-verified ordinary ownerless/unforked private chat admissions with matching native Submission/request-origin can invoke `propose_routine`. HTTP, unknown/legacy, hidden tasks, automatic-memory and result-reference contexts cannot propose or confirm. The physical provider request also removes that tool from ineligible contexts. Model/renderer selections are public UUIDs/labels resolved against current Engine authority; label mismatches reject. Every definition or ceiling change requires a new owner-confirmed exact preview.

B owns the sole task writer and permanent admission identities. A binding and native admission share one rollback transaction. Final HTTP sends (including retries) and actual guarded tool implementations recheck native identity, live state, cancel/attention, deadline and exact current grants before committing consumption. New grants never widen a frozen ceiling. MCP calls retain exact server/tool fingerprints and unsafe replay restrictions; restart never connects. Attention closure verifies stopped native scope and related pending/approved/executing/uncertain Actions separately. Closing attention never approves/replays an Action or undoes an external operation.

After an awaited budget reservation, the Engine synchronously rechecks lifecycle
state, cancellation and the seal epoch at the tool implementation boundary. The
provider carries that check through its asynchronous gate and invokes it immediately
before physical fetch. Every seal advances the epoch, so resume cannot revive an
older waiting invocation. A committed reservation remains charged even when this
last check refuses dispatch; no already-sent effect is rolled back.

Inbox is durable metadata plus references, independent of Renderer. Engine reauthorizes saved ID targets before navigation. Notifications contain fixed generic text only; click/receipt is no proof of delivery/read and never grants authority. Claim-before-send may lose a hint; no automatic resend. Resident mode and notifications default off independently; unavailable tray restores a visible window/quit route. Suspend/quit seals future sends, but an already-dispatched request or filesystem operation cannot be rolled back. Approval recorded after seal stays approved without dispatch and requires explicit owner resume later. Failed startup close retains the owner lock. OS shutdown deadlines/power loss remain outside graceful-close guarantees.

Proposal/task/Inbox/delivery/settings markers participate in the same startup/dynamic/post-snapshot HTTP privacy checks and first-private-write coordinator. Disable/read/hide/archive/end never declassifies history. Empty/default reads remain non-private; corrupt persisted markers fail closed. Tests race first proposal/settings writes against supplied-Agent snapshot and submit. Result-reference requests are explicitly owner staged, still untrusted and excluded from automatic-memory evidence/proposal provenance. Model-provider requests can contain authorized instructions/tool context; no forensic deletion or prompt-injection completeness claim is added.

Evidence and platform limitations.
