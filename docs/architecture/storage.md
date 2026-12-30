# Storage and recovery

Core resolves two roots for each [runtime channel](../../apps/core/src/runtime/channels.ts).
`WIVYN_HOME` holds configuration and extension files. `WIVYN_DATA_DIRECTORY` holds private runtime
data. Keep both roots separate between channels, including nested and symlinked paths.

| Build | Home | Data directory |
| --- | --- | --- |
| Release / Stable | `~/.wivyn` | `~/Library/Application Support/Wivyn` |
| Nightly | `~/.wivyn-nightly` | `~/Library/Application Support/Wivyn Nightly` |
| Debug / Dev | `~/.wivyn-dev` | `<repo>/data` |
| UITest | Explicit temporary directory | Explicit temporary directory |

Launching Core without an explicit channel selects Dev. Its default data directory is `data/`
under the working directory. Use explicit temporary roots for UITest. Tests and evaluations
that instantiate the runtime directly can supply their own stores.

## What is authoritative

- Pi Durable owns conversation checkpoints and history inside Core's `wivyn.sqlite`. Keep SQLite sidecars
  with their databases. Never remove WAL files to clear a startup failure.
- The [mind journal and participants](mind.md) form a coordinated set under `modules/`.
  Restoring an arbitrary subset can combine incompatible histories.
- Session search uses a rebuildable index. A missing search hit does not establish that the original
  turn is gone. Look up the conversation snapshot first.
- [Gateway and tool configuration](../guides/configuration.md) belongs to the active home.
  The native app receives typed views. Never inspect a real owner's files to construct a fixture.

## Tool output files

Core saves oversized Web, Code Mode and redacted connector results under `tool-output/<conversationId>/` in the
data directory. Linux creates and removes files through the pinned directory descriptor in
`/proc/self/fd`. On macOS, Node's filesystem API lacks directory-relative `openat` and `unlinkat`.
Core uses Darwin's `O_NOFOLLOW_ANY` to reject symlinks throughout the canonical path and checks
directory and file identities before writing. A real directory swap can still redirect creation
of an empty file between checks. Cleanup by pathname is best effort.

Code Mode stores sanitized full text and image references in the Pi run result until task retirement.
The final transcript points to managed files. Image writes use unique directories and exclusive creation.
Files, including artifacts from abandoned attempts, remain with the conversation output directory
until it is removed. Clearing skips Code Mode results without a trusted recovery path.

## When Core cannot open

[Directory locks](../../apps/core/src/runtime/lock.ts) protect the data directory (`engine.lock`)
and home (`home.lock`). Check which channel and process owns each root. Quit the corresponding
app normally. Core can reclaim a lock when the recorded process has exited or its PID was reused.
A live matching process or unverifiable legacy PID requires inspection. Do not blindly delete locks.

## When a reply was interrupted

On restart, committed answers and tool results are reused. Pending work can resume from a durable
checkpoint once a model is available. Startup recovery and historical fork initialization also
idempotently clear retired `wivyn.plan` state and restore any hidden tools in `AgentDoc.modelTools`
without touching todos or transcript history. Pi Durable counts an interrupted in-flight model request as
a failed attempt. It backs off before retrying and can end the run if retries are exhausted.
An interrupted tool can replay only if it declares replay safe. Admission idempotency does not
guarantee exactly-once provider billing or external side effects. The [crash test](../../apps/core/src/testing/generation-recovery.test.ts)
checks process recovery with a queued follow-up. It does not simulate power loss.

## Upgrading Pi Durable

Before first opening an older store with a new build, quit the app and back up the complete
channel data directory, including the module stores and SQLite sidecars. The upgrade from
Pi Durable 1.4 to 1.11 migrates SQLite indexes and task checkpoints. To roll back, quit the
app and restore the matching pre-upgrade data with the old build. Do not open migrated data
with an older Core.

For channel migration and one-way Nightly seeding see [release operations](../guides/release.md).
