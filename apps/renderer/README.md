# Wivyn desktop renderer

This React/strict TypeScript UI runs in the real Electron window at a secure app-local origin. It polls the narrow preload bridge, validates public DTOs, and renders model text as text. It never calls the legacy Engine HTTP service. `apps/web` remains the separate browser development diagnostic.

The unstyled slice includes accessible readiness, a single durable conversation, Enter to send, Shift+Enter for newline, composition-safe keyboard handling, pending/answered/failed states, and retained ambiguous submissions. A submit ACK never creates an assistant answer. Sending requires a configured connected Engine; keyless history remains readable. Unknown admission makes the original draft read-only until reconciliation or same-ID retry.

Build with `pnpm build`; launch with `pnpm dev:desktop`; verify actual Electron behavior with `pnpm e2e:desktop`. DOM input tests do not establish native Pinyin candidate behavior. Long-history performance, visual design and OS screen-reader testing remain follow-ups.
