# ADR-0021: Durable turn file evidence

> **Superseded** by the `changes` and `rewind` modules (WIVYN-110, WIVYN-113, WIVYN-114): per-turn baselines are taken by the file tools themselves, not from a Git working-tree snapshot, and rewind restores them ([PROTOCOL](../PROTOCOL.md#turn-changes-and-rewind-wivyn-110)). Its Git snapshot design and code are gone; the text below is history.

Status: accepted for WIVYN-43. First numbered ADR-0016 by mistake alongside [ADR-0016: ask_owner](0016-ask-owner.md); renumbered 2026-11-14.

## Context

Tool-result-only capture misses shell and Vine filesystem changes. A successful native write can also precede cancellation or process shutdown without a committed tool result. Git HEAD and index comparisons wrongly attribute pre-existing dirty content.

## Decision

Heartwood owns a typed native Pi Durable conversation document for per-request file evidence. Before the first generation request, persist the selected Git project's bounded current working-tree snapshot. After native input settlement, compare eligible files and commit a finalized bounded delta. Reconcile unfinished evidence on startup before resume and during history reads. Never recompute finalized history.

For non-Git conversations, persist exact-path before-version intent inside the existing native write wrapper before the filesystem mutation. Reconcile those paths after settlement even if the native tool result is an interruption error. Unknown tool semantics remain uncovered. Do not enumerate an unbound home or non-Git tree.

Patching tool-result details alone is smaller but cannot cover arbitrary shell or Vine mutations. A filesystem watcher adds lifecycle and missed-event recovery complexity without a reliable before-version baseline. The bounded per-turn document fits the existing Harness ownership and keeps runtime details out of the GUI.

## Consequences

Filesystem and SQLite commits are not atomic. Saved intent closes the lost-result window but cannot prove actor attribution or prevent concurrent external edits. The UI describes observed project changes and explicit scope. Eligible text, enumeration, snapshot and diff budgets can leave incomplete coverage. Renames use deletion and addition. Private, hidden, ignored and unsupported files are excluded. Saved baselines and history remain private unencrypted local data. See the [contract](../PROTOCOL.md#turn-changes-and-rewind-wivyn-110) for exact bounds and recovery behavior.
