# Pergola components for v2

> **Outdated.** Pergola's React component plan, replaced by the native app in [ADR-0019](../DECISIONS/0019-native-core.md).

Status: planned, owner decisions of 2026-10-23. The component inventory for [ADR-0014](../DECISIONS/0014-v2-architecture.md): what Pergola needs so that Wivyn can do real work in front of the owner. It builds on the [redesign baseline](README.md) (stack, tokens, banned list) and the [glossary](../GLOSSARY.md). Issues live in Linear milestone *M4 v2 内核：能干活*.

## Prerequisite: the full Rings view

Pergola can only show what Accord carries. Accord transcript v2 ([WIVYN-36](https://linear.app/yeman/issue/WIVYN-36)) projects Rings into an ordered list of items — `message`, `reasoning`, `tool` (name, arguments, status, output, `details`, content kind), `error`, `partial` — that survives restarts. Heartwood decides each tool's content kind; Pergola never branches on tool names.

## Inventory

| Group | Component | Notes | Issue |
| --- | --- | --- | --- |
| Shell | Title strip, sidebar, main card | As built; conversations grouped by project directory, the rest under 日常 | [WIVYN-41](https://linear.app/yeman/issue/WIVYN-41) |
| Shell | Tab strip | Open conversations in the title strip, named by their titles; project path and branch in the tooltip; replaces the conversation header | [WIVYN-51](https://linear.app/yeman/issue/WIVYN-51) |
| Conversation | Message | Owner and Wivyn, existing bubble rules | — |
| Conversation | Markdown | `streamdown`; file paths open in the editor through Main | [WIVYN-27](https://linear.app/yeman/issue/WIVYN-27) |
| Conversation | CodeBlock | `shiki`, languages loaded on demand; copy lives on the block only | WIVYN-27 |
| Conversation | Streaming text | Live item replaced in place by the saved one | [WIVYN-28](https://linear.app/yeman/issue/WIVYN-28) |
| Work | Trace row | One row for all work: icon, tense-correct title, quiet description, expandable body | [WIVYN-38](https://linear.app/yeman/issue/WIVYN-38) |
| Work | Body by content kind | `terminal` (command, live output, exit code), `diff`, `file` (path and lines), `text`/`json` fallback | WIVYN-38 |
| Work | Reasoning | Folded to one line, shimmer while generating | WIVYN-38 |
| Input | Composer additions | Project chip, model menu, context usage | [WIVYN-39](https://linear.app/yeman/issue/WIVYN-39) |
| Input | Ask card | The former confirmation shape, now "Wivyn 问你" behind the core `ask_owner` tool | [WIVYN-40](https://linear.app/yeman/issue/WIVYN-40) |
| Settings | 模型, Vines, Graft, 关于 | Implemented with live model form, plugin status and file Skill reads; [configuration](../FILE-CONFIGURATION.md) | [WIVYN-42](https://linear.app/yeman/issue/WIVYN-42) |
| Later | Turn change summary | Files changed in a turn, each opening its diff | [WIVYN-43](https://linear.app/yeman/issue/WIVYN-43) |

Retired with [WIVYN-33](https://linear.app/yeman/issue/WIVYN-33): the action confirmation card. Deleted with WIVYN-75: Tasks, Routines, Inbox, Memories and the MCP/Web/background settings. Memory returns as a Vine page in M5.

## Rules

- **Generic by content, not by tool.** A new Vine's tool shows correctly without UI changes; specialised bodies exist only per content kind.
- **Part names appear in English** (Heartwood, Hiraeth, Vines, Graft) as proper nouns beside Chinese copy; see the [glossary](../GLOSSARY.md#rules).
- **Specimen first.** Every component is shown in the preview specimen ([WIVYN-37](https://linear.app/yeman/issue/WIVYN-37)) with contract-validated sample data, reviewed by the owner, then wired to real data.
- New dependencies: `streamdown` and `shiki`, granted by the owner on 2026-10-23; pin exact versions.

## Order

WIVYN-36 → WIVYN-37 (owner review) → WIVYN-38, WIVYN-27, WIVYN-28, WIVYN-40 → WIVYN-26 and WIVYN-29 → WIVYN-39, WIVYN-41, WIVYN-42.
