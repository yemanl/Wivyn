# ADR-0006: GPUI native Desktop with Node.js/TypeScript Pi Durable Engine

**Status: owner-selected candidate for feasibility testing, NOT accepted for product adoption.** [SPIKE-001 PR #10](https://github.com/Yeman-sker/Wivyn/pull/10) reports **No-Go** at the pinned version. [SPIKE-002 #11](https://github.com/Yeman-sker/Wivyn/issues/11) is the next, focused validation gate. Pi Durable is retained regardless.

## Context

The owner rejected the prior browser-based Wivyn interface ([PR #6](https://github.com/Yeman-sker/Wivyn/pull/6)). Wivyn must be a real native-rendered **desktop** personal Agent, with high priority on responsiveness, resource consumption, long-running Agent reliability and control of local data. The owner explicitly requires **Pi Durable** as Agent Runtime and permits UI code to be restructured. The existing React/Vite browser UI is a diagnostic scaffold, not a product foundation.

## Decision

1. **Rust + GPUI (candidate renderer under test)** for GPU-accelerated native UI. No WebView/Electron/Tauri as the target product renderer. Pin official GPUI revision and Rust toolchain, keep Cargo.lock; treat upstream pre-1.0 changes as an explicit integration risk.
2. **Node.js + TypeScript + Pi Durable/Pi AI** for Agent Engine. SQLite persistence remains **Engine-owned**. Do not replace the Pi Durable Harness with Rig, LangChain or an ad hoc agent framework.
3. **Separate OS processes**. A Rust desktop host supervises a trusted Engine child, with a private, app-owned, versioned IPC boundary. First PoC uses child **stdio JSON lines** with strict caps and correlation; no unauthenticated new HTTP service. The transport is an experiment, not an immutable production protocol.
4. Native UI never handles provider secrets, opens SQLite, executes tools or starts a shell from model output. Use an IPC allowlist of specific operations. For development retain existing TypeScript HTTP adapter until native parity is proven.
5. First feasibility target is macOS ARM64. The Windows/Linux release decision remains open; no cross-platform success claim without target-specific tests.

## Alternatives considered

- **Electron + React:** faster build ecosystem, Chromium memory/process costs and a web-rendered GUI; fails the chosen native-renderer goal.
- **Tauri + React:** a packaged desktop app using system WebView, typically lower overhead than bundling Chromium, but not native-rendered UI; declined as final rendering strategy.
- **Slint + Rust:** plausible GPU-native fallback, but needs its own verification of Chinese IME, markdown, code text and composition behavior.
- **SwiftUI + AppKit:** strong macOS-specific option, but would reduce cross-platform portability if future Windows/Linux is selected.
- **Rust-only Agent:** rejected because Pi Durable is the explicit requirement and its APIs live in TypeScript/JavaScript. Rewriting the Agent discards desired runtime semantics without measured benefit.
- **GPUI + Rust/Node FFI in one process:** potentially eliminates IPC, but couples crash/memory/ownership domains and limits independent Agent lifetime. Not the first experiment.

## Consequences

**Benefits (to be verified):** independent native UI thread, potentially lower renderer overhead, no browser UI dependency, Engine can persist tasks independently of view state.

**Costs:** dual-language builds, native toolchain and packaging, extra Node child RSS, IPC correctness, platform-specific input and accessibility testing, GPUI pre-1.0 compatibility.

**Not yet decided:** final desktop OS support; system background daemon lifetime and authorization; production IPC/auth mechanism; installer/signing/update design; aesthetics.

## Validation and reversal

**First PoC outcome:** PR #10 successfully demonstrated native GPUI windowing, typed private IPC and real Pi Durable/SQLite restart behavior, but did **not** establish Chinese candidate/commit input, native accessibility controls or complete real 10,000-item scrolling. These are blocking product gates; passing Rust/Node CI does not override the No-Go. See [SPIKE-002](https://github.com/Yeman-sker/Wivyn/issues/11) for the explicit retest plan.

No full app rewrite, release claim or GPUI perf claim until [DESKTOP](../DESKTOP.md) PoC passes and [PERFORMANCE](../PERFORMANCE.md) evidence is reviewed. A failed PoC triggers a targeted architecture reconsideration, **not** replacement of Pi Durable. Any target-stack reversal requires a new ADR.

## References

- [Official GPUI README](https://github.com/zed-industries/zed/blob/main/crates/gpui/README.md) (pre-1.0; `gpui_platform` features vary by OS).
- [Official Pi Durable README](https://github.com/earendil-works/pi/blob/main/packages/durable/README.md) (Harness, SQLite, resume, re-submission semantics).
- [Engineering architecture](../ARCHITECTURE.md) and [security baseline](../SECURITY.md).
