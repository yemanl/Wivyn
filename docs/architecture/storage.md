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

## When Core cannot open

[Directory locks](../../apps/core/src/runtime/lock.ts) protect the data directory (`engine.lock`)
and home (`home.lock`). Check which channel and process owns each root. Quit the corresponding
app normally. Core can reclaim a lock when the recorded process has exited or its PID was reused.
A live matching process or unverifiable legacy PID requires inspection. Do not blindly delete locks.

## When a reply was interrupted

On restart, committed answers are reused. Pending work can resume from a durable checkpoint once
a model is available. An interrupted upstream call can be sent again. Admission idempotency does
not guarantee exactly-once provider billing or external side effects. Restart tests establish
process recovery only. They do not simulate power loss.

For channel migration and one-way Nightly seeding see [release operations](../guides/release.md).
