# Wivyn web

The React/Vite UI displays actual engine connectivity. Run the root `pnpm dev` and open `http://127.0.0.1:5173`. The GUI validates engine health with [shared schemas](../../packages/contracts/README.md), polls every three seconds, and provides an immediate retry button.

Connection state is a discriminated union of checking, connected, and disconnected. A failed request, non-200 response, invalid schema, or two-second timeout produces the disconnected state. The UI has live status announcements, keyboard focus, and a narrow-screen layout. It loads no remote fonts or graphics and has no animation.

No environment variables, provider SDKs, engine source, or database packages belong in this app. The runtime is unavailable, so there is no chat input. Run `pnpm --filter @wivyn/web exec vite preview` after a root build to inspect generated assets at the allowed origin. Follow [brand](../../docs/BRAND.md) and [security](../../docs/SECURITY.md).
