# Desktop performance validation protocol

**Status: measurement plan only. No GPUI Desktop performance results exist yet.**

## Objective and principle

Measure the **whole Wivyn Desktop**, including Rust GPUI UI process, Node.js Pi Durable Engine, SQLite and any helper processes. Do not report a bare GPUI demo benchmark as complete-product performance. Include reproduction commands, OS build, device CPU/GPU, RAM, power state, toolchain revisions, run count and raw samples in the PoC PR. Avoid comparing across dissimilar machines.

## Workloads

1. **Cold start to interactive**: from a clean app process start to visible native window that can accept a keyboard input, with Engine readiness communicated separately. Take 20 repeats from a controlled state; report median, p95 and range. Explicitly label what is cached and what is truly cold.
2. **Idle resource use**: 5 minutes after startup with no model call; sample complete process-tree RSS/PSS where available, CPU % and wakeups/energy if supported. Include both GPUI and Node Engine and baseline with Engine off. Repeat at least 3 times.
3. **Input latency / IME**: capture input event to visual update with instrumentation if feasible (otherwise state proxy and limitations). Test English + Chinese composition, Backspace, selection, paste, emoji, combining glyphs and 200% scaling.
4. **Long conversation rendering**: 1,000 and 10,000 **synthetic, non-private** items, mixture of multiline Chinese/English/Markdown-like code samples. Record p50/p95 frame time or scroll dropped frames, CPU and memory delta. Verify virtualization if necessary.
5. **IPC overhead**: 100/1,000 sequential and bounded-concurrent health/snapshot calls with small and moderate payloads. Report p50/p95 round-trip time, bytes, errors and backpressure behavior; no API key or real provider required.
6. **Recovery**: confirm UI survives an Engine child crash and reports disconnected. For a graceful Engine restart, verify committed Pi Durable/SQLite state. For SIGKILL, the current engine may leave a stale lock; **do not auto-delete it**. After separately verified manual lock-owner recovery, prove the data reopens intact. Record both behaviors distinctly.
7. **Soak**: keep both processes open for 30 minutes with idle and periodic mocked turns; monitor memory growth, child restarts and sustained CPU.

## Provisional engineering budgets (initial goals, not established facts)

All numbers need hardware context and owner review before being enforced in CI:

| Signal | Initial target | Notes |
| --- | --- | --- |
| Main window responsiveness | Input-to-visible update p95 under 50 ms | Measured on reference macOS ARM64 release build |
| Scrolling | Frame time p95 under 33 ms at 1,000 items | Run 10,000-item stress separately and disclose results; do not hide slow cases |
| Idle background CPU | Under 1% **combined** CPU on reference host | 5-min stabilized interval; explain system wakeups |
| Native app ready time | Under 1.5 s median from clean process launch | Distinguish interactive UI from ready model |
| Crash isolation | UI stays responsive when Engine child fails | No fabricated connected state, bounded retry |

These are **hypotheses**, not a commitment and not claims of measurement. Record results even if budgets fail; a correctness failure (IME, data integrity, secret exposure) is blocking regardless of speed.

## Evidence format

Include `platform.json`, `measurements.csv`, a short `README.md` documenting commands and sampling, and captured screenshots/screen recordings of **synthetic data only** where feasible. Generate artifacts from actual measurements, never fabricate. Test with a **release** profile as well as debug (clearly separate).

Document metric formulas, start/stop timestamps, sampling errors and whether helpers/OS daemons are included. Include raw data and a summary table, without claiming statistical certainty from tiny samples.

## Pass / fail

Pass requires native window + stable Chinese IME + bounded IPC + surviving Engine crash + SQLite restart recovery + reported whole-app measurements + reproducible toolchain on the reference platform. Missing data, silent crash, leaked provider secrets, non-working native input or false status are blockers. A numerical budget miss triggers optimization or a technical decision discussion, not a fake pass.

If GPUI fails a critical constraint, revisit the renderer through a new ADR while **retaining Pi Durable**.
