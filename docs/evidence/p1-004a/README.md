# P1-004A: approved filesystem actions (standalone)

Issue [#44](https://github.com/Yeman-sker/Wivyn/issues/44), frozen contract
[#43](https://github.com/Yeman-sker/Wivyn/issues/43). Based on latest merged main
`15c39b66e3fd726598a09a9f9db4e2c5adbeaf8a`. This slice is **not registered in the
Desktop Agent**. It supplies real standalone behavior and a pure review component;
complete private IPC and actual action GUI acceptance belong to sequential D.
Shared STATUS/security/architecture/package scripts are intentionally unchanged,
as required by #43. D must update them before exposing this capability.

## Architecture decisions

- [Canonical version-1 contracts](../../../packages/contracts/src/actions.ts)
  contain strict proposal, decision and result schemas; no provider/runtime/database
  dependency. UTF-8 files are bounded to 8,192 bytes; serialized preview to 48,000
  bytes; approvals last ten minutes; the Session holds at most 128 proposals with
  **no eviction**. Capacity rejects safely; retention/archival is a future design
  that must preserve consumed identities and unresolved outcomes.
- [Service](../../../apps/engine/src/actions/service.ts) implements
  `proposed -> approved -> executing -> applied | stale | uncertain | failed`;
  `proposed -> denied | stale`. All terminal states are immutable. A private
  approve/deny is first-decision-wins; duplicate decisions return current state,
  including an opposing decision after consumption. Decision recording never writes
  a file. A model cannot supply conversation identity, native request key, workspace
  root, baseline, approval, expiry, preview or hashes.
- Immutable proposal digest binds version, UUIDs, operation, Engine-bound canonical
  workspace path/device/inode identity, relative path, direct parent device/inode,
  original content SHA-256/absence plus file device/inode/size/mtime/ctime/mode,
  proposed content and digest, preview digest and timestamps. Preview is exact
  before/after text plus a deterministic full-document unified diff, including
  CRLF/BOM and missing-final-newline markers. This is deliberately not a minimal
  edit algorithm. Changed content, a same-content different inode, changed directory,
  expiry and revoked grant invalidate execution.
- [Native Session store](../../../apps/engine/src/actions/store.ts) uses pinned
  Pi Durable 1.2.0 `defineDoc`, `Harness.commit`, `Tx.doc`. There is no second DB,
  scheduler or execution loop. Each commit validates the bounded complete state,
  hashes and exact approved decision; corruption fails closed. The injectable
  `ActionDurablePort.transaction` must be atomic, serialized, rollback-on-throw and
  durable on success. Callbacks perform no external I/O. Native failures are redacted.
- [Filesystem adapter](../../../apps/engine/src/actions/filesystem.ts) reuses
  existing `workspaceTools()` root/data exclusion and root-identity validation;
  it does **not** install that extension or change the existing tools. Every check
  fetches the current trusted grant. Relative component validation matches the
  conservative read policy. All hidden/credential-like components, symlinks,
  hardlinks, special files, invalid UTF-8, binary controls, oversized files and
  unsupported platforms fail closed. Setuid/setgid/sticky files are denied.
- Execution first commits `executing`, then creates a same-directory exclusive,
  no-follow staging file; writes and fsyncs bounded UTF-8 bytes; records its inode
  in SQLite; verifies staging identity/content and the current target, grant,
  parent and approval expiry immediately before publication. Creation uses an
  exclusive hard-link publication (cannot clobber an existing name) and unlinks
  staging; replacement uses atomic rename. The parent directory is fsynced and
  the resulting content/inode rechecked before recording success. Replace preserves
  ordinary permission bits; new files use 0600. Owner/ACL/xattrs are not preserved.
- [Native extension](../../../apps/engine/src/actions/extension.ts) registers
  **only** `propose_text_action`, `callers: ["model"]`, `replay: "unsafe"`.
  Engine binds its public conversation UUID; `api.taskId` supplies the stable
  request key. Retries with that key compare exact original arguments and return
  the existing proposal. No approval/execute/shell/network tool exists. Tool output
  contains only safe relative path, ID, status and proposed digest, never root or
  raw OS errors. Pinned native unsafe ToolTask recovery does not re-enter execute;
  this is tested using a real offline provider and interrupted `afterTool` hook.

## Crash/recovery semantics

SQLite and the filesystem are **not one transaction**. An execution intent is
committed before any side effect. Only the winner of the atomic `approved ->
executing` claim may write. Any repeated execute returns the recorded state and
never tries staging/publication again. The in-memory active set suppresses recovery
against this instance's running call; it is not a process lock.

At startup, **before resuming native tasks or admitting work**, D calls
`pendingRecovery()` then `reconcile()` for each intent, after establishing that the
previous executor has stopped. If current root/parent policy still holds and the
observed target is the recorded staged device/inode **and** expected digest, the
result becomes `applied / observed_after_restart`. This describes an observed
result, not an acknowledgement or proof of exactly-once execution. Matching bytes
alone never prove application. Any other observation, unchanged baseline, absent
file, revoked grant or read failure becomes terminal `uncertain / interrupted`.
Recovery performs reads and durable commits only. It never publishes a staged file,
restores a baseline, or reissues a write. An uncertain action stays uncertain even
if later execution/reconciliation is requested; the owner must inspect the target
and decide manually whether a **new explicitly approved proposal** is appropriate.

An I/O error after publication begins is uncertain, including directory fsync,
create-link cleanup and final verification errors. A lost final SQLite commit ACK
can leave either committed success/uncertainty or an executing intent; restart
reads authoritative state and reconciles only the latter. A lost intent ACK may
leave a durable intent with no filesystem change; restart still reports uncertainty.
Errors proven before publication can be definite `failed` or `stale`.

Interrupted or rejected attempts may leave `.wivyn-action-<proposal UUID>.tmp` in
the target directory. These names are excluded by existing workspace read policy.
They are never reused or automatically removed: inode/hardlink state may be
ambiguous. Owner inspection/manual cleanup while Engine is stopped is required;
a leftover staging name does not authorize publication. A crash between create's
link and staging unlink can leave two links and therefore conservatively reports
uncertain. Staging contains the proposed private content and inherits ordinary
replacement permissions after writing; local data is unencrypted.

## Integrator instructions (D)

1. Re-export the actions contracts through the shared package index and adapt the
   local source imports in `actions/domain.ts` and the pure renderer files to the
   package export. These local source imports allow isolated source tests/typecheck
   without changing forbidden package/index files. The Engine's existing build
   includes only shared entrypoints, so it intentionally does not emit this module
   yet. Do not interpret the existing build pass as integrated production wiring.
2. In the existing private Engine, reuse its one Harness, ownership lock and actual
   canonical data directory: `createActionStore(harness)` plus
   `createActionFilesystem({ dataDirectory, currentGrant })`, then
   `createActionService(store, filesystem)`. `currentGrant` is an **Engine-only**
   callback returning `{root: canonicalRoot, identity: existingWorkspaceIdentity}`
   from the already verified, database-bound current read grant, or undefined when
   revoked. Neither persistence nor model/renderer arguments can supply a grant.
   Never pass an unvalidated environment root directly as this capability.
3. Construct one service per Engine. Before native resume, reconcile pending intents
   with the previous executor stopped. Do not reconcile concurrently against a
   second service that might still be writing. Existing single Engine ownership
   remains mandatory. Native model/tool execution may not call `decide` or `execute`.
4. Install `createActionExtension(service, verifiedPublicConversationId)` only for
   registered private conversations with a current workspace grant. Preserve the
   sticky workspace-history marker and HTTP rejection **before** task recovery.
   Check conversation ownership/registration at IPC boundaries. This module's
   conversation UUID validation is shape validation, not registry authorization.
5. Add narrowly allowlisted, versioned **private** get/list/review/decision DTOs and
   sender/argument/reply-size validation in Engine/main/preload. The canonical
   `ActionDecisionSchema` is a decision payload, not a transport envelope. Use `service.list(verifiedPublicConversationId)` for the bounded authoritative
   conversation projection;
   never let the browser diagnostic approve, enumerate private proposals or execute.
   Call `execute(id, conversationId)` only after persisted exact approval; separate
   native ToolTask recovery from this trusted private call. If D adds a mutating
   native tool/task, it must use unsafe/no-automatic-replay semantics and preserve
   this durable intent/reconciliation gate.
6. Mount [ActionReview](../../../apps/renderer/src/features/actions/ActionReview.tsx)
   with a validated `ActionResult`, parent-controlled `busy` and safe error text.
   The component renders text (React escapes HTML), shows workspace/target/expiry,
   exact before/after and diff, and emits only exact approve/deny payloads. Parent
   owns IPC, state refresh, navigation during ambiguous replies and result errors.
   Do not claim an approve ACK implies application; uncertain replies need a get
   and authoritative state. The component has no filesystem or runtime access.
7. Extend the root `test` globs to include these two new exclusive directories.
   #43 forbids changing the manifest and existing test files during A/B/C work;
   its request for automatic discovery conflicts with main's explicit test globs.
   This slice therefore runs its tests explicitly. D must resolve discovery before
   integration and add real Electron action approval/denial/stale/restart tests.
8. Update shared STATUS, SECURITY, ARCHITECTURE and CONTRACTS; expose stable-tree,
   provider/private-content disclosure and uncertainty limitations in the final UX.
   Run all gates and real isolated Electron tests for the integrated journey.

## Security limitations and evidence boundary

Portable Node lacks complete descriptor-relative openat/renameat operations.
Final O_NOFOLLOW, descriptor identity and repeated canonical checks cannot exclude
hostile parent swaps, mount changes, or another local process changing staging or
target after its last check. **Only stable, owner-controlled local trees are
supported.** There is no hostile concurrent-filesystem, OS sandbox, exactly-once,
network-filesystem, secure-erasure or power-loss guarantee. Existing SQLite NORMAL
synchronous behavior remains unchanged. A blocked filesystem syscall cannot be
forcibly interrupted. Revocation/expiry is rechecked at execution; it cannot undo a
syscall already dispatched. This slice adds no delete/move/patch/shell capability,
automatic temp cleanup, grant upgrade, model approval or GUI bridge.

Credential-like names are conservative filters, not content secret detection.
Ordinary-name sensitive content can appear in private proposals/previews and
unencrypted SQLite history and can enter configured provider context through
existing read tools. No new network transfer path or diagnostic logging is added.
Hardlink rejection does not prove file provenance. macOS/Linux source tests and
Linux container regressions do not certify native IME/accessibility, Windows,
installer/signing or hostile-local-process behavior. Windows fails closed.

See [verification](verification.md) for commands/results and retained logs.
