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
