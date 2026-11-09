# Glossary

> **Outdated.** [ADR-0019](DECISIONS/0019-native-core.md) retires these names for plain industry names, with no aliases; this page is deleted once the code is renamed. The ADR maps old names to new.

Wivyn's parts are named after the body of an old wisteria, not its flowers: still, old and weighty, so the names carry calm and nobility while the romance stays in how they are used ([ADR-0015](DECISIONS/0015-naming.md)). This page is the single source of names. A new part takes its name from the same plant.

> A wisteria grows in a quiet garden. Its **Heartwood** keeps every moment in its **Rings**. It reaches into the world with **Tendrils** and climbs a **Trellis**. Its **Hiraeth** holds what it longs to remember of you. At dusk it keeps **Vesper**. You sit beneath it in the **Pergola**.

| Name | 中文 | What it is | In code |
| --- | --- | --- | --- |
| **Heartwood** | 心材 | The long-lived core process that owns the Harness and the database (formerly "Engine") | `apps/heartwood`, `@wivyn/heartwood` |
| **Rings** | 年轮 | The durable log: every commit is a ring | `rings.sqlite` |
| **Tendril** | 卷须 | The real computer: `read`, `write`, `edit`, `bash` | built-in Vine `tendril` |
| **Mien** | 风仪 | Context assembly: how Wivyn carries itself in each moment (identity, owner, project, environment) | built-in Vine `mien` |
| **Hiraeth** | 思念 | Memory: `USER.md`, `MEMORY.md`, project memory and daily notes in the home, in every prompt and searchable ([ADR-0018](DECISIONS/0018-hiraeth-memory.md)) | built-in Vine `hiraeth` (files, prompt and search since WIVYN-59 and WIVYN-60; the page in WIVYN-64) |
| **Graft** | 嫁接 | Skills as files in `~/.wivyn/skills`, grafted onto the vine | built-in Vine `graft` |
| **Burgeon** | 萌 | Vines Wivyn writes for itself in `~/.wivyn/extensions`, hot-reloaded (removed in WIVYN-88) | built-in Vine `burgeon`, `apps/heartwood/seeds` |
| **Trellis** | 藤架 | The plugin host: loads Vines, switches them on and off (`~/.wivyn/vines.json`), opens the Harness, dispatches methods and events ([ADR-0017](DECISIONS/0017-trellis.md)) | `apps/heartwood/src/trellis/` |
| **Vine** | 藤 | A plugin: a Pi Durable extension plus methods, events, an api and a lifecycle, written with `defineVine` from `@wivyn/vine` | `packages/vine`, `apps/heartwood/src/vines/`, `~/.wivyn/extensions` |
| **Pergola** | 花廊 | The desktop interface, where the owner sits with Wivyn | `apps/pergola`, `@wivyn/pergola` |
| **Accord** | 契 | The protocol between Pergola and Heartwood | `packages/accord`, `@wivyn/accord` |
| **Vesper** | 暮省 | Reflection: notes before compaction, the daily consolidation into curated memory, Skill drafts ([ADR-0018](DECISIONS/0018-hiraeth-memory.md)) | built-in Vine `vesper` (M5, WIVYN-61–63) |
| **Pruning** | 修剪 | Testing, evaluation and simplification | — |

## Rules

- **Model-facing names stay plain.** Tool names the model sees (`read`, `bash`, `memory_search`) are ordinary English, because the model understands them best.
- **Storage keys keep their kinds.** Document and task kinds already written are not renamed; they change only when their module is rebuilt.
- **The interface shows these names in English**, as proper nouns beside Chinese copy, like Wivyn and MCP (owner decision, 2026-10-23): `Heartwood 未连接`, the Settings section **Vines**. Use them only where the text names the part; ordinary nouns stay Chinese (一条记忆, 新记忆). The 中文 column gives the meaning, not a label.
- Older documents say "Engine", "renderer" and "contracts"; read them as Heartwood, Pergola and Accord.
