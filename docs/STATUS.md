# Status

What demonstrably exists on `main` today. Update it in the same commit as any change to what Wivyn can do. The history of how it got here, with old names, is in [archive/STATUS-LOG](archive/STATUS-LOG.md).

## Now

Wivyn is between frontends ([ADR-0019](DECISIONS/0019-native-core.md)). The core works and is covered by tests; the native app in `apps/macos` is a first skeleton.

- **The core** (`apps/core`) runs the agent with Pi Durable and SQLite: conversations with durable, idempotent admission, streaming transcripts, cancel, restart recovery, and the modules in [ARCHITECTURE](ARCHITECTURE.md#modules). The agent is not gated.
- **Models** come from `~/.wivyn/config.json` or the environment, with probes, discovery and compaction settings ([CONFIGURATION](CONFIGURATION.md)).
- **Memory, Skills, MCP and Web** are files in the home and work without a restart.
- **The channel** is newline-delimited JSON over the core's stdin and stdout (WIVYN-92). `node apps/core/dist/main.js` runs the core on its own; closing stdin closes it cleanly ([PROTOCOL](PROTOCOL.md#the-channel-wivyn-92)).
- **The app** (WIVYN-93) starts the core from this checkout, lists its conversations in a window and follows its changes. Its Swift protocol types are generated from `packages/protocol` (`pnpm swift`). Its design pass (WIVYN-94, -95) runs on sample data with `-design YES`: the shell, the transcript, the composer, and the 藤雾 palette in light and dark, chosen in Settings → 外观. A reply's words are Markdown set by TextKit 2 (headings, lists, quotes, code blocks, tables), and arriving text is paced and faded in. Inline code backgrounds follow the code font's baseline and capital height, keeping their vertical alignment independent of the surrounding line's leading (WIVYN-96). A run of reasoning and tool calls is one line that opens onto its steps and their output (terminal, diff, search, file, web); a question and a plan are cards, the task list docks on the composer, and failed and stopped turns say so. The composer is a tray holding a writing sheet: on the sheet, files and images (attached, pasted or dropped), a text view where Return sends and never while an input method composes, and a seal that sends and stops; suggestions for `@` files and `/` Skills; and under the sheet a rail with the project, the context gauge, the model by its maker's mark and the thinking level (Off to Max). The sidebar (WIVYN-97) shows each conversation once: every project as a heading over its conversations (five, then the rest on request), then the conversations outside any listed project under 最近. Within a group pinned conversations come first, then the rest by last update. Above them, search and the new-conversation button share a line, and a line names what Wivyn is working on now, or what has ended and waits to be looked at, and goes there on a click. ⌘N on a conversation that is still blank does not add another. Projects can be added with the folder picker, pinned, revealed in Finder, removed without touching files or history, and used to create a conversation already bound to that directory. The core saves the project list in `~/.wivyn/projects.json`, discovers existing bindings, and retains hidden entries so removed projects stay removed; the app remembers expanded folders. There is no 已归档 entry: search still finds archived conversations and their menu restores them; a bud (`· o O o`) marks those that are working, from the core's list, and stays open and still on one whose run ended while the owner was elsewhere, until it is opened (kept by the app for the launch; it does not tell an answer from a failure). The selection's fill slides between rows. A row's menu, on right-click or its hover button, pins, renames inline, archives and shows the project in Finder; search (⌘K) filters by title or project folder, and ⌘N starts a conversation. These work live against the core as well as on sample data, and the core keeps the selection, so the app opens where the owner left it. All of it runs on sample data; live, the composer reads the models, the context, the Skills and a project's files from the core and can change the model and bind or clear a project (refused while a turn is pending). Sending, stopping and attachments are not wired yet, and the thinking level is kept by the app: the core has no setting for it.
- **Storage** is `wivyn.sqlite` in the data directory and `~/.wivyn/modules/<name>` per module, both started empty in WIVYN-89; nothing was migrated from `rings.sqlite`.

## Not there yet

- **The app's journeys**: the transcript, the composer, settings. The Electron app was deleted in WIVYN-90; the last commit that has it is `1f27b5e`.
- **Packaging, signing and updates.**
- **Pruned features**, to return on the same module shape: sub-agents (`task`), per-turn changes and rewind, the Git review panel, memory consolidation, and `diagram_check`. The last commit that has them is `e247d5f` (WIVYN-87).

## Known outdated docs

- A few method descriptions in [PROTOCOL](PROTOCOL.md) still mention the Electron window.
- [SECURITY](SECURITY.md) still describes the Electron process boundary; the core is now reachable only through its parent's stdin. It is the owner's to rewrite.

## Verification

`pnpm typecheck && pnpm test && pnpm build && pnpm run docs`, plus `pnpm smoke`, and for the app `swift test` in `apps/macos/WivynKit` and an `xcodebuild` build. There is no desktop E2E until the app's XCUITest suite exists.
