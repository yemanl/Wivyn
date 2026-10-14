# Serialized IPC health measurements

This measures the built Node desktop adapter over real child stdio on the reference macOS ARM64 machine. It is a small-payload transport measurement. It does not measure GPUI, native input, provider generation, SQLite read/write latency, or the combined desktop process tree. No faster/slower comparison or GPUI adoption claim follows from these samples.

## Reproduction

From the repository root, run:

```sh
pnpm --filter @wivyn/contracts build
pnpm --filter @wivyn/engine build
node scripts/benchmark-ipc.mjs
```

The [benchmark script](../../../../scripts/benchmark-ipc.mjs) overwrites these synthetic measurement files after a successful complete run. It launches the compiled `apps/engine/dist/desktop.js` through the running Node executable with no shell and only a private temporary data-directory environment variable. Each of six children opens real Pi Durable and SQLite without provider credentials. The script performs 100 and 1,000 sequential health calls for each of three repetitions, interleaved by sample count. Each child first completes a handshake and ten excluded health warmups. Each child then shuts down gracefully and its temporary data directory is removed.

`process.hrtime.bigint()` starts immediately before writing a health request and stops after reading and parsing its response and checking the strict response schema, matching UUID, matching type, and `not_configured` readiness. This includes client validation overhead. UUID creation and request JSON serialization happen before the timer. Requests and responses contain 100 and 204 bytes respectively, including newline. The client has one request in flight and a five-second response deadline. No timed response is discarded, retried, or substituted. `p50` and `p95` use nearest-rank percentiles. Failure aborts the run rather than publishing partial successful evidence.

## Recorded run

The [platform record](platform.json) includes actual timestamps, Node and OS versions, CPU, RAM, load averages, and SHA256 hashes of the measured adapter, agent, desktop contracts, and measurement script. The [raw CSV](measurements.csv) has all 3,300 timed responses. The [summary](summary.json) preserves per-run percentile values. All 3,300 responses passed validation and correlation, with zero errors.

| Health calls | Repeat | p50 ms | p95 ms | Min ms | Max ms |
| --- | --- | --- | --- | --- | --- |
| 100 | 1 | 0.032042 | 0.089750 | 0.020792 | 0.670125 |
| 1,000 | 1 | 0.034709 | 0.160000 | 0.019875 | 3.338208 |
| 100 | 2 | 0.025208 | 0.060166 | 0.020458 | 0.993833 |
| 1,000 | 2 | 0.028000 | 0.092792 | 0.019375 | 0.800833 |
| 100 | 3 | 0.031041 | 0.101209 | 0.020500 | 1.501916 |
| 1,000 | 3 | 0.030084 | 0.128917 | 0.018208 | 1.306625 |

## Limits

These are warm health calls after real engine initialization. Health reports in-memory engine readiness and does not access SQLite per call. The microsecond results therefore do not imply that snapshots or admission are as fast. The Node load generator also differs from the Rust client. Each repetition starts a new engine and database; startup and shutdown are excluded from the timed samples.

Native PoC build and test work ran concurrently on this machine. Power state was not measured. The recorded load averages disclose environmental noise. No profiler isolated a limiting resource, so these samples support observed round-trip latency and zero-error correlation only. They do not establish a throughput ceiling, optimization opportunity, or renderer comparison. Three repetitions meet this evidence request but are insufficient for a fine statistical comparison. Snapshot payloads and bounded concurrency are recorded separately in [extended measurements](extended/README.md). Combined UI latency and a 30-minute soak remain separate measurements.
