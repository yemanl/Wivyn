# Wivyn desktop renderer

This React/strict TypeScript UI runs in the real Electron window at a secure app-local origin. It polls the narrow preload bridge, validates public DTOs, and renders model text as text. It never calls the legacy Engine HTTP service. `apps/web` remains the separate browser development diagnostic.

Issue #15 adds a reading-workspace preview on the merged desktop foundation. Its appearance is **not approved**; see the [design rationale and alternative concept](../../docs/DESIGN-PREVIEW.md). `main.tsx` holds the context bar and anchored composer; `useConversation.ts` preserves snapshot/admission state; `Transcript.tsx` holds presentational history and scroll following; `style.css` defines small light/dark system tokens. No framework, font, runtime or bridge dependency was added.

Accessible readiness, one durable conversation, Enter to send, Shift+Enter newline, composition-safe keyboard handling (including keyCode 229), pending/answered/failed states and retained ambiguous submissions remain. A submit ACK never creates an assistant answer. Sending requires a configured connected Engine; keyless history remains readable. Unknown admission makes the original draft read-only until reconciliation or same-ID retry. The composer remains editable while disconnected for ordinary drafts. Completed provider failures do not offer an invented same-request regeneration feature.

The transcript scrolls independently of the fixed editor. Durable content changes follow only when the reader was near the bottom; ordinary snapshot polls do not force-jump. Latest messages returns to the end. Text is rendered without raw HTML, wraps and remains selectable. Conversation ID is inspectable in a native details disclosure rather than permanently occupying the reading space.

Build with `pnpm build`; launch with `pnpm dev:desktop`; verify actual Electron behavior with `pnpm e2e:desktop`. DOM composition dispatch is not native Pinyin candidate proof. Long-history performance/virtualization, OS screen-reader testing, packaging and final visual approval remain follow-ups.
