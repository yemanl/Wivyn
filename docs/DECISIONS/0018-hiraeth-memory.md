# ADR-0018: Hiraeth 2 — memory is files, kept by two Vines

> **Superseded** by [ADR-0022](0022-mind.md): mind state moves to core-owned module SQLite databases, coordinated by a changeset log. The file architecture below is historical. Earlier amendments in [ADR-0019](0019-native-core.md) and [ADR-0020](0020-packaging-and-channels.md) had removed Vines and moved module state under `dataDirectory`.

Status: superseded, 2026-11-14; originally accepted, 2026-11-07 (owner authorised the M5 plan on [WIVYN-58](https://linear.app/yeman/issue/WIVYN-58) and asked for it to be carried out without further review). Builds on [ADR-0017](0017-trellis.md).

## Context

Wivyn has had no memory since WIVYN-75 deleted Hiraeth v1, a SQLite store of facts with its own policy, consolidator and screens. The v3 survey ([WIVYN-56](https://linear.app/yeman/issue/WIVYN-56)) found that the agents people trust keep memory as files they can read and edit:

- OpenClaw keeps `MEMORY.md`, daily notes and a flush before compaction.
- Hermes keeps "how to do it" as Skills and "what happened" as searchable sessions.
- Grok Bot was criticised for memory the owner cannot inspect.

ADR-0017 makes every capability a Vine, so memory must be built from the same parts as any other Vine and be removable like one.

## Decision

### Two Vines

- **`hiraeth`** keeps memory. It owns the files, puts the curated ones in every prompt, indexes all of them for search, and serves the Hiraeth page. It never calls a model.
- **`vesper`** reflects. Everything that uses a model to write memory belongs to it:
  - notes before compaction;
  - the daily consolidation;
  - Skill drafts.

  It writes memory only through `ctx.use('hiraeth')` and declares `requires: ['hiraeth']`.

Turning memory off means turning these two Vines off (WIVYN-81). No other Vine knows about memory. The coding evaluation compares runs with and without them (WIVYN-57).

### Files

Memory lives in the Wivyn home. The files are the truth: Wivyn and the owner edit them with any tool, and an edit takes effect on the next request.

| File | Holds | In every prompt |
| --- | --- | --- |
| `USER.md` | Who the owner is: preferences, habits, context | Yes |
| `MEMORY.md` | Curated long-term facts | Yes |
| `projects/<key>/MEMORY.md` | One project's conventions, commands and pitfalls | Yes, in that project's conversations |
| `memory/YYYY-MM-DD.md` | The day's notes, in local time | No, searched only |
| `VESPER.md` | Vesper's log: what it promoted, changed or removed, and why | No |

- `SOUL.md` stays with Mien: it is who Wivyn is, not what it remembers. `USER.md` moves from Mien to hiraeth.
- A project's key is the base name of its canonical directory, a dash, and the first eight hex digits of the SHA-256 of that path, for example `wivyn-3f2a9c1b`. Two projects with the same name stay apart. A moved project starts a new memory, and its old folder remains until the owner deletes it.
- Project memory lives in the home, not in the repository, so memory never ends up in a commit.

### Injection

hiraeth adds three prompt sections, `user`, `memory` and `project-memory`, after Mien's.

- The limits are 8,000 characters for `USER.md` and 12,000 for each `MEMORY.md`. A longer file is cut at the limit and ends with `[truncated: read <path> for the rest]`, as Mien does for `AGENTS.md`.
- Vesper keeps the curated files under their limits.
- Sections render before each request, and only changed text is sent again, so a memory file that changes once a day keeps the provider's prompt cache warm the rest of the time.
- hiraeth's own section says which file holds which kind of memory and gives their paths. Wivyn writes them with Tendril's `write` and `edit`. hiraeth adds no tool for writing: the files are the interface.

### Index

- hiraeth keeps a full-text index in `~/.wivyn/vines/hiraeth/index.sqlite`, its own directory, not `rings.sqlite`. A Vine's derived data belongs to the Vine.
- It holds:
  - every memory file, cut into paragraphs with their path and first line;
  - the owner's and Wivyn's messages from every conversation in Rings. Tool output is left out.
- It is refreshed before each search, for the files that changed and the conversation entries that are new. Deleting it is always safe: the next search rebuilds it.
- SQLite FTS5 with the `trigram` tokenizer, so Chinese text matches without a word segmenter. Node 22.22's built-in SQLite was checked to support it. A query shorter than three characters falls back to a substring match.
- No vector search. Revisit only if the evaluation shows that text search misses what matters.
- Tools `memory_search` and `session_search` (`effect: 'none'`) return paths, lines, titles, times and snippets. Wivyn reads the full text with `read`.

### Vesper

- **Before compaction.** A `beforeCompact` hook makes one model call over the messages about to be summarised. It appends what the day's note does not have yet. It never declines the compaction or changes the summary, and a failure only adds a line to `VESPER.md`.
- **Once a day.** The first time Heartwood runs on a new local day, Vesper reads:
  - the last seven days of notes;
  - the curated files;
  - recent conversations, through `session_search`.

  Then it does three things:
  - It promotes what recurs on at least two days or in two conversations, or what the owner asked it to remember.
  - It rewrites or removes what is outdated or contradicted.
  - It drafts or improves a Skill (`origin: vesper`) for a procedure done at least twice.
- **What it writes.** Curated files are replaced whole. `VESPER.md` gets one dated section per run that says what changed and why.
- **Restarts and the owner's say.** A run is safe to repeat: its state (the last day it ran and the Skills the owner deleted) is in `~/.wivyn/vines/vesper/state.json`, updated only after the files are written, and a day's log section is never written twice. A Skill the owner deleted is not drafted again.
- **Models.** Vesper uses the configured model through `ctx.use('models')`, as the title Vine does. With no model configured, it does nothing.
- **Off.** Turning Vesper off (WIVYN-81) stops all of it. There is no separate setting.
- **Not yet.** Consolidating after every turn waits until daily use or the evaluation shows a need.

### The page

hiraeth registers the first Pergola page (WIVYN-64): the memory files by kind, rendered as Markdown, editable in place, with search. Its methods accept only the memory files above and reject any other path, `..` and symbolic links. There is no new IPC; everything goes through `call('hiraeth', …)`.

## Consequences

- Memory is inspectable and portable: plain Markdown in `~/.wivyn` that the owner can read, edit, back up or delete. There is no hidden store.
- What Wivyn remembers depends on Wivyn and Vesper writing well. The evaluation and the week of daily use in WIVYN-66 test that.
- Memory files and the index hold private content. They stay in the home and are never committed, like the rest of `~/.wivyn`.
- Vesper spends one extra model call before each compaction and a few once a day.
- v1 memory is not imported (ADR-0017). Its rows stay unread in SQLite.
