# External source register

These are research and design references, not vendored libraries unless separately installed. Verify current state before implementation.

| Resource | Why | Checked |
| --- | --- | --- |
| [Pi Durable README](https://github.com/earendil-works/pi/blob/main/packages/durable/README.md) | Harness, storage, replay, extension APIs | 2026-10-14 |
| [Pi Durable package](https://github.com/earendil-works/pi/blob/main/packages/durable/package.json) | Version and exports (`1.2.0` observed) | 2026-10-14 |
| [Pi Agent Core README](https://github.com/earendil-works/pi/blob/main/packages/agent/README.md) | Alternative lightweight agent runtime | 2026-10-14 |
| [MonoCode](https://github.com/hardbeat920/monocode) | Desktop GUI interaction reference | 2026-10-14 |
| [Zeron](https://github.com/zeronsh/zeron) | GUI performance and separation inspiration | 2026-10-14 |
| [Claude eval/hill-climbing article](https://claude.dev/blog/automating-eval-design-and-hillclimbing/) | Evaluation-driven iteration | 2026-10-14 |

Do not rely on an earlier conversation's package version if the lockfile and installed API disagree. The lockfile is authoritative for the build; tests are authoritative for behavior.

## Installed API review for Issue #3

Pi Durable, Pi AI, and Chord are pinned to 1.2.0. Installed declarations/source and the upstream README were checked for Harness lifecycle, app documents, native submission deduplication, viewState disposal, provider creation, OpenAI chat-completions transport, and Node SQLite. Native watch does not replay; native duplicate admission does not compare message content. App snapshots and a persistent immutable-payload ledger address these limits. Local deterministic HTTP tests exercise the actual installed runtime rather than emulating persistence.

## Native Desktop stack (2026-10-14)

- [Official GPUI README](https://github.com/zed-industries/zed/blob/main/crates/gpui/README.md): pre-1.0 native GPU UI; `gpui_platform` platform flags. Pin version/revision and validate actual checkout.
- [Pi Durable](https://github.com/earendil-works/pi/blob/main/packages/durable/README.md): Node/TypeScript Harness/SQLite, resume and request ID semantics retained in Desktop architecture.
- [Desktop ADR](DECISIONS/0006-native-desktop-gpui.md) and [performance protocol](PERFORMANCE.md): targets, not implementation evidence.
