# ADR-0006: Electron + React Desktop and Playwright-first verification

> **Superseded** by [ADR-0019](0019-native-core.md) (proposed, 2026-11-09): the desktop becomes a native macOS app. Electron and the Playwright suite stay only until the switch.

**Status: accepted technical direction by the owner (2026-10-14); foundation implementation merged in PR #14 (Issue #13).**

## Context

Wivyn is a **desktop-first** personal Agent. It must be fast to build *with coding Agents*, and those Agents must independently run the **actual desktop UI end-to-end**, just as they can with Playwright and websites. Performance matters, but reliable interaction, accessible text and CI verifiability are hard requirements.

Earlier [GPUI PoC PR #10](https://github.com/Yeman-sker/Wivyn/pull/10) compiled and demonstrated bounded IPC and Pi Durable/SQLite recovery. Yet stable native Chinese candidate/commit, usable accessibility controls, and complete 10k scrolling were not proven, with repeated agent-driven verification effort. The proposed [GPUI architecture PR #8](https://github.com/Yeman-sker/Wivyn/pull/8) was not merged. It is superseded as an unadopted design, **not** an accepted ADR on main.

## Decision

1. Use **Electron** for a packaged Desktop shell, **React + strict TypeScript** for a Chromium-rendered **local UI**, and **Playwright Electron automation** for the primary full-window E2E workflow.
2. Retain **Node.js + TypeScript + Pi Durable/Pi AI** as the **only Agent runtime**, with SQLite ownership in the isolated Agent Engine. No Rig, no Rust rewrite of Pi Durable, no fake persistence.
3. Prefer a supervised Electron **utilityProcess** as a Node-capable separate Engine process; prove compatibility with Pi Durable/Node SQLite and packaged paths. If it fails, document an alternate bundled Node child and protocol. Keep the Engine and renderer isolated.
4. Use `contextIsolation`, sandboxing, no renderer Node integration, strict CSP, minimal typed preload API, sender validation, and deny unapproved renderer navigation/remote scripts/permissions. Never embed provider keys in renderer.
5. Prioritize **real Electron Playwright tests** in CI: build -> boot actual Electron app -> submit to deterministic test provider -> see committed persisted answer -> quit and restart -> see same history -> no duplicate turn on retry -> screenshots/trace when failures happen. A browser-only Playwright test is supplemental, not a substitute.
6. Defer animation/branding, streaming, multiple conversations, write tools and packaging features until the tested desktop vertical slice passes. The rejected design [PR #6](https://github.com/Yeman-sker/Wivyn/pull/6) remains rejected.

## Considered alternatives

- **GPUI + Rust native UI:** high control/performance potential, but the existing targeted PoC gave No-Go for Wivyn's current agent-driven desktop verification workflow. Archive results; may revisit only with a concrete measured reason.
- **Qt Quick/QML:** mature native text/list components, but a Playwright-equivalent free integrated automation path is less direct; commercial Squish is an alternative with different constraints.
- **Tauri/WebView + WebdriverIO:** viable and often lower renderer footprint, but E2E/sidecar/OS browser engine variability currently adds complexity relative to Electron/Playwright.
- **Flutter:** viable cross-platform UI but introduces Dart and a different integration testing toolchain, reducing reuse of React/TypeScript tests.
- **Browser-only Vite app:** quick UI but **not the requested desktop product**.
- **Electron main-process Agent:** potentially simple, but long-running Pi Durable/model work should not endanger the main process UI/OS event loop or widen privileges in the renderer.

## Consequences

**Benefits:** one TypeScript-centric interface/engine ecosystem, mature DOM/text component and accessibility tooling, Playwright screenshots/traces/locators, native desktop system integration, strong coding-agent verification loop.

**Costs:** Chromium bundle footprint, multiple processes, potential memory/idle battery overhead, Electron security work, and experimental status of Playwright's Electron API. These are explicit measurements and compatibility gates rather than assumed wins.

## Migration/reversal rule

**Do not prematurely optimize by porting the UI to native Rust.** First profile the *real complete desktop app* on representative long conversations/idle workload. Reconsider renderer only when measured performance justifies it **and** the replacement passes equivalent automated desktop E2E, IME and accessibility gates. Pi Durable remains fixed.

## References

- [Electron process and security guidance](https://www.electronjs.org/docs/latest/tutorial/security/)
- [Electron utilityProcess](https://www.electronjs.org/docs/latest/api/utility-process)
- [Playwright Electron API (experimental)](https://playwright.dev/docs/api/class-electron)
- [Desktop implementation policy](../DESKTOP.md) and [E2E protocol](../E2E.md)

## Implementation compatibility evidence

Issue #13 uses Electron 44.7.2/embedded Node 24.21.0 and Playwright 1.64.1. Actual-window tests prove the current Pi Durable 1.2.0 built ESM and node:sqlite work inside utilityProcess; no alternate system Node child is needed. Main loads local build assets in both dev and test modes. Installer/ASAR compatibility and OS release verification remain deferred; see evidence.
