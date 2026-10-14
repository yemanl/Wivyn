# Issue #9: native GPUI technical validation

**Decision: No-Go for product adoption.** The native window, bounded IPC and actual Pi Durable persistence work on the reference Mac. The custom input and buttons lack usable accessibility nodes. Chinese candidate-window behavior, complete 10k scrolling, physical input latency, true cold-start-to-input and distribution remain open gates. This result does not authorize a renderer or agent-runtime replacement. Retain Pi Durable and resolve the blocking gates in a separately approved spike before building a product UI.

This branch starts at main `3ae2720`. Architecture PR #8 was read at `14c1218` while still unmerged; Issue #9 supplies the approved stack and scope. No browser mockup, product visual design or unrelated module refactor is included.

## Artifact and environment

| Item | Reference value |
| --- | --- |
| Device | Apple M4, 10 CPU cores, 16 GiB RAM, AC power |
| OS | macOS ARM64 27.0.1, build 26A434 |
| SDK | Xcode-beta, `/Applications/Xcode-beta.app/Contents/Developer` |
| Rust | 1.98.1; `rust-toolchain.toml` and Cargo.lock committed |
| GPUI and gpui_platform | Official Zed commit `c403bc6af644cd0ab60c90045ac6dc3436218809` |
| Platform features | Defaults disabled; `font-kit`, `runtime_shaders` |
| Node / pnpm | 22.22.3 / 10.6.0 |
| Engine | Existing Pi Durable / Pi AI / Chord 1.2.0 and engine-owned SQLite |
| Native build | Release; SHA256 `05d2cc08e0d4f2a9f9acd90c13efcd68714921ce28d480e0d5a29197f67e21fb` |

An initial ahead-of-time Metal shader build failed because the selected Xcode lacked the Metal compiler component. The pinned upstream runtime-shader feature compiled successfully without replacing GPUI. Runtime Metal compilation and warm shader/filesystem caches affect startup measurements. A debug performance comparison was not performed.

The manual controller used an ignored development `.app` wrapper containing a hard link to this exact release executable so macOS app inventory could identify it. This wrapper is not a packaged release: the executable still depends on checkout-relative Node engine files, and Node is not bundled. Screenshots contain synthetic text only. No database, live credentials, private conversations or raw model errors are committed.

[Source SHA256 manifest](source-sha256.json) identifies the implementation and measurement scripts. Built IPC hashes in both IPC datasets match the final regenerated artifacts.

## Reproduction

From the repository root on a Mac with the documented SDK:

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm smoke
pnpm build
pnpm bundle-check
node scripts/check-docs.mjs
cargo fmt --manifest-path apps/desktop/Cargo.toml -- --check
cargo test --locked --manifest-path apps/desktop/Cargo.toml -j 2
cargo build --release --locked --manifest-path apps/desktop/Cargo.toml -j 2
node scripts/desktop-demo.mjs
```

Use fresh output directories for each performance run; append-only measurements must not mix repetitions from separate invocations:

```sh
python3 scripts/desktop-benchmark.py --mode launch --output /tmp/wivyn-native-launch
python3 scripts/desktop-benchmark.py --mode scroll --output /tmp/wivyn-native-scroll
python3 scripts/desktop-benchmark.py --mode idle --output /tmp/wivyn-native-idle
python3 scripts/desktop-benchmark.py --mode soak --output /tmp/wivyn-native-soak
python3 -B scripts/desktop-benchmark-summary.py \
  /tmp/wivyn-native-launch /tmp/wivyn-native-scroll \
  /tmp/wivyn-native-idle /tmp/wivyn-native-soak \
  --output /tmp/wivyn-native-summary.json
node scripts/benchmark-ipc.mjs
node scripts/benchmark-ipc.mjs --extended
```

The IPC script writes its fixed `docs/evidence/issue-9/ipc/` destination, or its `extended/` subdirectory with `--extended`; it does not support an output argument. Preserve existing artifacts before rerunning it.

The native sampler creates isolated temporary data, resolves the trusted Node executable, clears inherited model configuration, samples the Rust host and its descendants, and waits for cleanup. Only a run with `sample_valid=1` may contribute to summaries. It requires a frame callback, actual validated Health and Snapshot, an observed owned Node child, no observed disconnect, zero exit status, minimum requested wall duration within 0.25 seconds, and no surviving observed process. Scroll runs additionally require all 599 intervals from 600 callbacks. The early-exit negative check rejected a nominal three-second run that quit after 2.226 seconds.

## Implemented behavior and automated checks

Rust launches the explicit trusted Node executable without a shell. Private JSON-lines envelopes contain schemaVersion, requestId, type and strictly validated payloads. Both directions enforce a 1 MiB payload cap excluding the newline. Normal queued requests cannot consume the reserved shutdown slot. Partial-frame deadlines, request timeouts, malformed and unmatched replies, EOF and an unresponsive shutdown fail closed. I/O and engine restart run outside the native UI thread.

The Node adapter reuses `openAgent()`, existing admission and snapshot contracts, the actual Harness and the SQLite owner lock. It provides handshake, health, snapshot, submit and shutdown. Stdout carries protocol only; diagnostics are fixed safe stderr strings. Provider configuration remains engine-only. The offline demo's localhost provider is a deterministic test fixture; the desktop transport opens no network listener.

Rust tests cover validation, frame limits, calendar timestamps, offset/grapheme handling, child failure, partial frames, queue saturation and bounded shutdown/reaping. Node tests exercise real Pi Durable answers, restart identity and request-ID idempotency, second-owner rejection, schema errors, keyless readiness, backpressure and partial-frame timeout. Existing HTTP and lifecycle tests remain in place.

The final local pass passed 13 Node contract/engine tests, three process-lifecycle tests, 13 Rust tests, typecheck, smoke, both builds, Rust format, bundle check and documentation checks. [Command logs](checks/README.md) retain the original misspelled `pnpm bundle:check` failure and the successful correction to `pnpm bundle-check`. Hosted CI is configured for Node checks on Linux and non-GUI Rust tests/release compilation on macOS; configured jobs are not passing hosted results.

## Manual reference matrix

Run `node scripts/desktop-demo.mjs`, select the installed Chinese Pinyin input method before the test, and use only synthetic text. Enter must commit composition or add a newline, never submit. Click Submit separately. Refresh reads durable history; Graceful restart must retain its conversation UUID and answer.

| Check | Result | Evidence / limit |
| --- | --- | --- |
| Actual native window and editable field | Observed | GPUI executable; no browser or WebView dependency |
| Pinyin composition / Chinese candidate commit | Not established | Final controlled attempts produced Latin `nihao`, not a proven Chinese commit: [attempt](native-ime-composition.jpg), [Enter result](native-ime-commit.jpg). Earlier exploratory marked text was observed, but a repeatable candidate/commit gate was not demonstrated; app-only capture also excludes external popup windows. |
| Selection, copy/paste and multiline | Observed | [Mixed multiline paste](native-multiline.jpg), [selection](native-selection.jpg), [copied duplicate](native-copy-paste.jpg); Enter added a newline without submission |
| Emoji / combining glyph / deletion | Partial manual evidence | [Combining grapheme deletion](native-grapheme-delete.jpg) leaves the family emoji; automated grapheme helpers cover family deletion and UTF-16 offsets |
| Resize / focus | Observed | [Native zoom/restore](native-resize.jpg), input refocus and keyboard editing; not a logical scaling test |
| Persisted answer and graceful restart | Observed | [Actual answer](native-offline-answer.jpg), [restart](native-restart.jpg), [process and identity record](native-lifecycle.json); same conversation and request UUID |
| Child SIGKILL isolation | Observed | [Editable disconnected window](native-crash-isolation.jpg), [instrumentation](native-crash.json); 25.607 ms to observed disconnected metric with 20 ms polling, not physical display latency |
| Normal window close | Observed on final executable | [Lifecycle record](native-lifecycle.json): launcher exit 0 and launcher/host/owned engine all absent |
| Verified manual stale-lock recovery | Observed | [Dead-owner verification](native-recovery.json), [reopened history](native-manual-recovery.jpg); only known synthetic lock removed, no automatic reclamation, zero provider calls after reopen |
| 10k synthetic virtualized list | Incomplete | [Render](native-10k-list.jpg) clips the third synthetic line. A controlled wheel attempt left the visible offset unchanged; complete programmatic callback sampling failed. No green wheel or 10k performance claim. |
| Accessibility / keyboard button activation | Blocked | AX tree exposes window chrome only, not input or action controls |
| 200% logical scaling and other IMEs | Unperformed | Retina backing pixels alone do not establish a scaling test |

Persisted rows were increased from 76 to 112 pixels after the manual pass found the third assistant line clipped. Synthetic rows remain 76 pixels. Long persisted messages still clip within fixed-height rows; soft wrapping, caret auto-scroll, accessible controls and screen-reader navigation require follow-up work.

## Performance results and limits

The final release datasets are [launch](native-launch/platform.json), [scroll](native-scroll/platform.json), [idle](native-idle/platform.json) and [soak](native-soak/platform.json). Each directory contains raw measurements and safe stderr/native metric logs. CSV line endings were normalized to LF for review, with every parsed cell verified unchanged. [The generated summary](native-summary.json) uses nearest-rank p50/p95 and reports maximum values, invalid runs and excluded CPU intervals. Negative `ps TIME` deltas are retained in raw data and excluded rather than presented as negative CPU usage.

The completed launch and 1k callback samples are:

| Measurement | Valid repetitions / samples | p50 | p95 | Maximum |
| --- | --- | --- | --- | --- |
| Warm launch to next-frame callback | 20 launches | 273.227 ms | 542.828 ms | 623.908 ms |
| Observed engine IPC readiness | Same 20 launches | 791.872 ms | 1,162.019 ms | 1,475.085 ms |
| Forced 1k-list callback interval | Three complete runs / 1,797 intervals | 6.285 ms | 12.367 ms | 667.870 ms |

The final 10k run did not complete the 599-interval gate within its configured 20-second window and is excluded; one 1k run also failed, and its two uniquely named retries succeeded. Failure evidence remains alongside valid runs. Stabilized idle completed three 360-second runs, with 172 resource samples after the first 300 seconds of each run:

| Resource (host + owned descendants) | p50 | p95 | Maximum |
| --- | --- | --- | --- |
| Summed RSS | 35.219 MiB | 75.188 MiB | 75.313 MiB |
| CPU interval estimate (one core = 100%) | 0.000% | 1.899% | 1.911% |

The 30-minute soak completed in 1,801.625 seconds, exit 0, `sample_valid=1`, one observed owned Node child, validated readiness, no recorded disconnect and no surviving observed process. Its 1,411 stabilized samples cover approximately 25 minutes after the first five minutes:

| Soak resource | p50 | p95 | Maximum |
| --- | --- | --- | --- |
| Summed RSS | 27.094 MiB | 38.484 MiB | 75.094 MiB |
| CPU interval estimate (one core = 100%) | 0.000% | 0.960% | 3.781% |

Stabilized RSS least-squares slope was −758.132 KiB/min, with first-to-last change −46,560 KiB. Resident-page reclamation and host pressure affect this value; a falling RSS curve does not prove absence of leaks or allocation growth. These are resident-page measurements under the recorded host load, not total allocation, PSS or a framework minimum memory requirement.

 The [serialized IPC report](ipc/README.md) and [bounded-concurrent IPC report](ipc/extended/README.md) contain 3,300 and 9,900 checked samples, respectively, with zero errors. Concurrent health, empty snapshot and 32 answered-turn snapshot use eight in-flight requests. The moderate response is 68,297 bytes and was built through actual durable submissions to the synthetic provider, then measured after a keyless reopen. Preparation and provider generation are excluded from RTT. These are Node-client warm transport results, including queueing, parsing and validation; they do not measure GUI, model generation or isolated SQLite cost.

Native launch measures process-entry Instant to the next GPUI frame callback, excluding exec overhead, physical display completion and proven input acceptance. Engine readiness is separate: the GUI observes actual Health and Snapshot, with up to the polling interval added. Neither value proves true cold-start-to-input. Scroll measures 600 forced list offsets and callback intervals, not GPU completion, display refresh, dropped frames or real wheel latency. Occlusion can affect upstream frame callbacks, but the cause of the incomplete 10k run is not established. These runs remain invalid in the raw evidence. [Manual input callback samples](manual-input-metrics.csv) contain duration-only data from the final executable; the sessions mix different edits and are not controlled physical-input repetitions.

Resource measurements sum `ps RSS` over the host and descendants, double-counting shared pages and excluding WindowServer/GPU-driver services. CPU is `100 * delta(sum ps TIME seconds) / delta(wall seconds)`, with one fully busy core equal to 100%; process-membership changes are omitted. Only elapsed >=300 seconds contributes to stabilized idle/soak resources. Idle repeats last 360 seconds, leaving approximately 60 seconds after stabilization. There is no Engine-off baseline, PSS, wakeup or energy measurement.

The host remained in normal desktop use. Final launch/scroll, idle and soak sampling overlapped, and build/test/manual activity occurred during parts of the runs. These are contended observations, not an isolated framework comparison or proof of a speed/memory improvement. Use the raw per-directory timestamps and load metadata when interpreting them. The 30-minute soak holds a keyless engine and synthetic 10k list idle; periodic mocked turns are not included, so it only partially exercises PR #8's soak workload.

The original sampler's tuple-index error produced an [invalid soak run](native-soak-invalid/measurements.csv) with `sample_valid=0`; it is excluded. Earlier candidate measurements were archived locally when the persisted-row fix changed the binary. The final tables use only the documented final executable hash.

## Acceptance and follow-up decision

PR #8's provisional budgets are comparison goals, not enforced CI limits. The 1k callback p95 is below 33 ms, but does not measure GPU frame completion. Warm launch callback median is below 1.5 s, but does not establish interactive startup. Stabilized idle CPU interval p95 of 1.899% exceeds the stated 1% combined goal under the recorded contention; no wakeup/energy explanation or isolation experiment was performed. The 50 ms physical input p95 gate remains unmeasured. Correctness and missing native-input/accessibility evidence independently block adoption.


| Issue #9 gate | Disposition |
| --- | --- |
| Pinned official native release build | Implemented and locally built |
| Native IME / 10k scrolling evidence | Partial; candidate-window and real wheel gates remain open |
| Real validated IPC and bounded failure paths | Implemented with automated checks |
| Crash isolation and shutdown | Automated checks and final manual process/GUI evidence |
| Offline durable answer / idempotency / single owner | Implemented with actual Pi Durable tests |
| Existing pnpm and docs checks | Passed locally; hosted CI requires separate inspection |
| Raw whole-process-tree measurements | Launch, 1k scroll, three idle runs and 30-min soak complete; 10k failure retained, missing metrics explicitly identified |
| Draft PR and Go / No-Go | No-Go recommendation; branch is submitted as a Draft PR for owner review |

The next owner-approved gate should focus on native accessibility, stable Chinese candidate placement/commit, wheel-driven scrolling and an isolated input/cold-start measurement. Packaging needs a separate explicit Node-runtime and signing/notarization plan. If those constraints cannot be met with the pinned GPUI stack, compare an alternative native renderer through a new ADR while preserving Pi Durable and SQLite ownership. No renderer substitution, automatic lock reclamation, merge, release or deployment is performed here.
