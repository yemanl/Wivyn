---
name: verify-wivyn
description: Launch, drive, measure, and verify the real Wivyn macOS native app (UITest bundle) in background isolation using cua-driver and deterministic AX + WindowServer screenshot probes. Use after any Wivyn macOS UI, Core-to-UI, layout, or interaction change, or when running /verify-wivyn.
---

# Verify Wivyn (macOS Native App)

Project-local verification harness for Wivyn (`apps/macos` + `apps/core`). Drives the real macOS app via `cua-driver` in background mode (zero focus steal) against an isolated `UITest` bundle (`app.wivyn.Wivyn.uitest`) and temporary `home`/`data`/`cwd` directories.

> **Hard Isolation Rule:** Never kill, relaunch, or mutate the owner's live `/Applications/Wivyn.app`, `/Applications/Wivyn Nightly.app`, or `~/.wivyn`. Always target the isolated `UITest` PID spawned by this harness.

---

## 1. Launch

The harness automatically checks whether the `UITest` build (`apps/macos/Wivyn.xcodeproj`, scheme `Wivyn`, configuration `UITest`) is missing or older than the newest `.swift`/`.plist`/`.pbxproj` file under `apps/macos/`, rebuilds if stale, and launches it with:
- `creates_new_application_instance: true` (background mode, zero focus steal)
- `-design YES` (deterministic fixture data for all screens; pass `--no-design` for blank start state)
- `-ApplePersistenceIgnoreState YES`
- Isolated temp `-wivynHome`, `-wivynDataDirectory`, `-wivynCwd`
- **Readiness signal**: `cua-driver list_windows` returns a `window_id` for the spawned PID AND `sidebar.settings` appears in `get_window_state` with `degraded: false`.

```bash
# Quick build freshness + launch + AX root health check
node .wivyn/skills/verify-wivyn/scripts/verify-wivyn.mjs --doctor

# Force clean xcodebuild before launching
node .wivyn/skills/verify-wivyn/scripts/verify-wivyn.mjs --doctor --rebuild
```

---

## 2. Doctor

Run `--doctor` before a full verification run (or after Xcode changes):

```bash
node .wivyn/skills/verify-wivyn/scripts/verify-wivyn.mjs --doctor --out /tmp/verify-wivyn-doctor
```

Doctor checks:
1. `cua-driver` binary responds and current macOS Space allows background AX (`!degraded`).
2. `UITest` bundle matches current `apps/macos` source mtime (rebuilds if stale unless `--no-build`).
3. Window opens, root accessibility IDs (`sidebar.mind`, `sidebar.settings`) exist, `zeroSizeCount === 0`.
4. Isolated PID exits cleanly on `Cmd+Q` and temp data dir is deleted.

---

## 3. Drive

All UI journeys map directly to screens in `.wivyn/feature-map.json` and drive real Swift `accessibilityIdentifier` handles (never hardcoded coordinates):

| Journey | Command | Feature Map Screens & Key IDs | Pass State |
| :--- | :--- | :--- | :--- |
| `core` (default) | `node .wivyn/skills/verify-wivyn/scripts/verify-wivyn.mjs --journey core --out /tmp/verify-wivyn-core` | `conversation-window` → `mind-page` (`sidebar.mind`) → `settings-page` (`sidebar.settings`) → back (`settings.back`) | Every transition produces non-zero AX delta, expected screen IDs appear, 0 zero-size controls |
| `mind` | `node .wivyn/skills/verify-wivyn/scripts/verify-wivyn.mjs --journey mind --out /tmp/verify-wivyn-mind` | `mind-page` facets: `mind.facet.thread` → `mind.facet.memory` → `mind.facet.prune` | All 3 facets reachable and render non-empty AX trees |
| `settings` | `node .wivyn/skills/verify-wivyn/scripts/verify-wivyn.mjs --journey settings --out /tmp/verify-wivyn-settings` | `settings-page`: `sidebar.settings` → `settings.back` | Settings rail opens and returns cleanly to conversation |
| `video` | `node .wivyn/skills/verify-wivyn/scripts/verify-wivyn.mjs --journey video --look light --video-fixture /tmp/demo.mp4 --out /tmp/verify-wivyn-video` | Inline `VideoBlock` + `VideoLightbox`: `prose.video.centerPlay` / `playPause` / `scrubber` / `speed` / `mute` / `expand` / `videoLightbox.close` | All 7 steps pass (including Lightbox state handoff and strict HUD auto-hide `forbidIds`) |
| `custom` | `node .wivyn/skills/verify-wivyn/scripts/verify-wivyn.mjs --journey custom --click sidebar.mind --click mind.facet.memory --out /tmp/verify-wivyn-custom` | Any valid Swift `accessibilityIdentifier` sequence | Each click succeeds on an enabled AX element and saves before/after artifacts |

For full end-to-end Core + streaming + tool-call + rewind + memory persistence regression (with a deterministic local OpenAI fixture gateway), run the repo's existing functional GUI smoke suite:

```bash
pnpm smoke:gui
```

**Known Gotchas:**
- **Exclusive Full-Screen Space**: If macOS is currently focused on an exclusive full-screen app Space, `cua-driver` returns `ax_window_unresolved` / `cua_background_space_unavailable`. Switch to a regular desktop Space and re-run.
- **Never use `-snapshot`**: SwiftUI `-snapshot` skips Metal/Core Animation layers; this harness always uses real WindowServer screenshots via `cua-driver get_window_state({ screenshot_out_file, max_image_dimension: 1800 })`.
- **Feature Map Button**: `titleStrip.featureMap` only appears when the active conversation workspace has a `.wivyn/feature-map.json` (in `-design YES` mode, verify whether it is present in the AX tree before clicking it).

---

## 4. Evidence & Measurements

Every run writes persistent artifacts into `--out <dir>` (default `/tmp/verify-wivyn-<timestamp>`):
- `<step>.png`: Real WindowServer PNG screenshots for before & after every step.
- `<step>.ax.md`: Full `cua-driver` accessibility tree dump per step.
- `recording.mp4` (and `lightbox-recording.mp4` when Lightbox opens, enabled by `--record`): Real 60fps Retina H.264 MP4 recorded directly from the isolated background window via ScreenCaptureKit `SCContentFilter(desktopIndependentWindow:)` (`scripts/record-window.swift`) — zero focus steal and zero desktop clutter. Use `--record` whenever demonstrating a new component, interaction motion, or full feature walkthrough to the owner (never stitch multi-frame contact-sheet images for demos).
- `probe-report.json`: Deterministic probe metrics per step:
  - `totalElements`, `interactiveCount`, `measuredRectCount`
  - `zeroSizeCount` (must be `0`), `clippedCount` (outside window bounds), `undersizedCount` (`< 24×24pt`)
  - `missingExpectedIds` (must be empty)
  - `delta` (`addedCount`, `removedCount`, sample IDs proving real UI transition)

**Mandatory Independent Review:** After generating evidence, hand the evidence directory (`probe-report.json` + all `.png` screenshots + `.wivyn/feature-map.json`) to a **fresh-context Evaluator subagent** following the global `ui-verify` skill. Do not self-approve your own UI screenshots.

---

## 5. Cleanup

Cleanup runs automatically in the script's `finally` block:
1. Sends `Cmd+Q` to the **exact** spawned `pid` + `window_id` (falling back to `SIGTERM` on that single PID if it does not exit within 8s).
2. Calls `cua-driver end_session` for this run's session ID only.
3. Deletes the temporary isolated `home`/`data`/`cwd` root (`verify-wivyn-isolated-*`).
4. **Preserves** the `--out` evidence directory and records `cleanup.exitedCleanly`, `cleanup.stillAlive`, `cleanup.tempRemoved`, and `cleanup.evidencePreserved` in `probe-report.json`.
