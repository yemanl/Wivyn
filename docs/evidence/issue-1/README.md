# Issue #1 browser evidence

Verified on 2026-10-14 using headed Chromium on macOS, Node 22.22.3, and pnpm 10.6.0.

| State | Artifact | Method |
| --- | --- | --- |
| Connected desktop, 1280 × 900 | [Screenshot](connected.png) | Start `pnpm dev`; open `http://127.0.0.1:5173`; confirm the validated health result. |
| Disconnected desktop, 1280 × 900 | [Screenshot](disconnected.png) | Stop dev; serve the built frontend with `pnpm --filter @wivyn/web exec vite preview` while the engine is stopped. |
| Recovered mobile, 390 × 844 | [Screenshot](mobile.png) | Start `pnpm --filter @wivyn/engine start` without reloading the existing preview page; automatic polling restores connected status. |

The mobile document width and viewport width were both 390 pixels, with no horizontal overflow. Screenshots were visually inspected. The connection control also retries immediately; the status region announces changes with `aria-live="polite"`. Screen-reader behavior and Windows lifecycle handling have not been verified.

Connection-refused browser errors are expected while the engine is stopped. The page does not claim model or conversation functionality. This evidence covers the connection skeleton, not a working agent runtime.

Root verification passed: frozen install, documentation links, strict typecheck, six contract/API/lifecycle tests, standalone API smoke, production build, and exclusion of injected fake provider-key sentinels from frontend assets. Vite reports nonfatal annotation warnings from the pinned Zod dependency. Hosted CI results are recorded in the pull request.
