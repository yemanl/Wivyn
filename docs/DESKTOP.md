# Wivyn Desktop-first product and engineering direction

> **Technical direction under validation (2026-10-14):** Rust + GPUI is the **preferred native Desktop UI candidate**, not yet accepted for product adoption. The fixed Agent stack is **Node.js + TypeScript + Pi Durable + SQLite**. [First PoC PR #10](https://github.com/Yeman-sker/Wivyn/pull/10) is **No-Go** because critical desktop input/accessibility/scrolling gates failed or remained unproven; [SPIKE-002 #11](https://github.com/Yeman-sker/Wivyn/issues/11) is the follow-up. There is no shipped native app.

## Product shape

Wivyn is a **desktop application**, not a website that happens to contain a chatbot. The previous browser-style design in [rejected PR #6](https://github.com/Yeman-sker/Wivyn/pull/6) is superseded and must not be implemented. Retain useful Agent Engine semantics, but allow restructuring of every layer as needed.

The owner chose GPUI as the first candidate for direct desktop rendering and potential efficiency. That is a hypothesis under testing, not a performance guarantee; upstream GPUI remains pre-1.0 with API churn.

## Stack decision

| Layer | Target or candidate | Boundary |
| --- | --- | --- |
| Desktop shell and native UI | Rust + **GPUI candidate (PoC No-Go)** | Native windowing, text editing, keyboard, menus, focus, frame rendering; product acceptance deferred |
| Agent Engine | Node.js + **TypeScript** | Pi Durable Harness, model/provider config, tools, tasks, recovery |
| Agent runtime | **Pi Durable / Pi AI** | Remains authoritative; **never replace with Rig** |
| Persistence | SQLite through Engine only | Exactly one owning Engine process; app data outside repo |
| Desktop-to-Engine transport | Private local IPC, versioned schemas | First PoC uses supervised child stdio messages; revise by ADR if needed |
| Build | Cargo + pinned Rust and pinned Node/pnpm | Reproducible release-mode builds; no wildcard GPUI dependencies |
| Packaging | Native desktop bundle with embedded runtime | Final target: no system Node/pnpm or browser required for ordinary use |

**Do not conflate UI and runtime:** the Rust UI must never call model providers directly, own SQLite, or import Pi Durable internal types. TypeScript can continue using Pi Durable safely in a separate supervised process.

## Operating system strategy

**First test platform:** macOS ARM64, because the existing Wivyn implementation evidence and Codex test machine use it. This is a testing convenience, **not a final supported OS matrix**. The eventual macOS/Windows/Linux release scope is an unresolved owner decision; follow-on platform-specific tests are necessary. GPUI's upstream `gpui_platform` specifies macOS Metal/font-kit, Windows Win32/DirectWrite and Linux Wayland/X11 options. Record real CI/build evidence; do not equate a Zed release with Wivyn packaging compatibility.

## Desktop minimal interaction inventory (technical only, not a visual design)

- One native window that launches without opening a browser or requiring `pnpm dev`.
- Text input supporting Chinese IME composition, selection, copy/paste and keyboard focus. Do not submit while IME is composing.
- Readiness distinguishes “Engine process connected” from “model configured and ready”.
- Display **one existing persisted root conversation** and its committed status. No fabricated sessions.
- Typed command invocation to Engine, request ID correlation, bounded messages and explicit timeout/cancellation semantics.
- Child process ownership, shutdown and crash reporting. A crashed Engine must not crash the UI. Existing SQLite ownership locks can remain after SIGKILL: fail closed, provide safe operator recovery guidance, and never clear locks blindly.
- Persisted conversation survives Engine restart. Background work after fully quitting UI is deferred and must not be claimed.
- Future OS integration (shortcuts, tray, notifications, drag/drop and updater) gets its own scoped Issues.

## PoC architecture contract

```text
Wivyn.app (Rust + GPUI)
  Native UI / Input / Renderer
     | owned child process; versioned, length-bounded JSON-line IPC
     v
Wivyn Engine child (Node.js + TypeScript)
  IPC adapter -> Pi Durable Harness -> SQLite
```

Use **stdin/stdout as the first IPC experiment**, not a public loopback listener. Reserve stdout exclusively for protocol; diagnostics go to redacted stderr. Strictly validate requests and responses on both sides; include `schemaVersion`, `requestId`, `type`, and bounded payload. No shell invocation or arbitrary method dispatch. Model secrets remain in Engine-only environment/configuration. No filesystem write or shell tools are enabled in the spike.

The existing loopback HTTP adapter may coexist for old tests. Do not remove it before a native replacement passes automated tests. Future IPC transport can change to UDS/Named Pipes if evidence justifies it.

## First PoC finding and second validation gate

[SPIKE-001 PR #10](https://github.com/Yeman-sker/Wivyn/pull/10) demonstrated a native GPUI window, pinned Rust build, private Node IPC and genuine Pi Durable persistence. **It did not pass** reliable Chinese IME candidate/commit, usable macOS Accessibility control semantics, or actual complete 10k-item scrolling; screenshots show Latin Pinyin and fixed-height clipping. This failure is not proof that GPUI as a framework can never work. [SPIKE-002 #11](https://github.com/Yeman-sker/Wivyn/issues/11) must isolate framework vs custom-component causes, test native input/accessibility/wheel scrolling, and fix ambiguous message admission retry before any product UI migration.

## Technical verification gates

**GPUI alone:** compile a pinned upstream GPUI revision; open native window; verify Chinese Pinyin input/candidate commit and composition-safe Enter, selection, paste, focus, resize and 200% scaling; exercise a virtualized list of 10,000 synthetic messages, with correct scrolling and no stalls.

**Bridge:** spawn trusted Node Engine by a deterministic path without shell; health/snapshot/submit command-response messages round-trip, no fake test-success states; handle EOF, malformed messages, crash, timeout and graceful close. Validate Pi Durable committed state across a controlled child restart, using deterministic fake model in tests.

**Packaging:** build a release-mode desktop binary; document what still requires separate packaging. A later packaged release must contain its own Node runtime/Engine and must not rely on pnpm, a development server or a browser. Do not claim “installable app” until an actual independently launched bundle is tested.

**Measurement:** collect reproducible cold start to interactive, aggregate process-tree RSS, idle CPU, scrolling frame times, input-to-render latency and restart recovery under controlled hardware and loads. Follow [PERFORMANCE](PERFORMANCE.md). No GPUI performance assertion without data.

## Stop / reconsider gate

If critical Chinese IME, accessibility, text rendering, packaging feasibility, Engine isolation or measured long-message performance fail in the PoC, **stop before migrating the product**. Report root cause and alternative options (e.g. Slint / platform-native UI) to the owner. The Agent Engine stays Pi Durable regardless.

## Outstanding product choices

- Definitive release OS targets and minimum versions.
- Which desktop OS integrations to prioritize (tray, quick-launch, hotkey, background process).
- Product-specific UI details after native controls and performance are proven.

The [architecture ADR](DECISIONS/0006-native-desktop-gpui.md) records the decision. [Actual status](STATUS.md) tracks what has been implemented; this document is a target spec.
