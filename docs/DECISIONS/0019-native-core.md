# ADR-0019: Native macOS app over a fixed Core

> **Accepted** Keep UI in Swift, execution in Core and the process boundary typed.

## Decision

Use SwiftUI and AppKit on macOS 27 and later for system integration, input, text selection and
window behavior. The Xcode app target owns the window. A local Swift package holds testable
transport and projection logic. Use system frameworks by default. Pin third-party Swift packages
and obtain owner approval for each one.

The app starts Node Core as a child. Use newline-delimited JSON over stdio to tie the service
lifetime to the app and avoid a separate listening endpoint. Generate Swift types from the
[shared contracts](../../packages/protocol/README.md). Keep provider secrets, Pi Durable and
SQLite ownership inside Core.

Install a fixed, ordered set of modules. Use plain names across source folders and contracts.
Changing the module table requires a source change. No runtime code loader or owner module
switches. A plugin manager would introduce another installation and lifecycle model. Configure
[Skills and services](../architecture/extensions.md) independently. Only the UITest entry point
honors `WIVYN_OFF`. Evaluation harnesses can supply their own module selection directly.

## Consequences

The two processes must evolve together. Test the real process boundary and verify the running app.
Use shared design tokens and native controls. The owner decides whether the experience is acceptable.
