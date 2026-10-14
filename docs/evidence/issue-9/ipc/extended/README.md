# Bounded concurrent IPC measurements

These samples measure the built Node adapter and real Pi Durable engine over child stdio with at most eight outstanding requests. The adapter processes requests serially; concurrency here measures queueing under a bounded load generator, not eight simultaneous engine operations. No GUI, native input, provider generation, renderer comparison, speedup, or throughput ceiling is measured.

## Reproduction

From the repository root:

```sh
pnpm --filter @wivyn/contracts build
pnpm --filter @wivyn/engine build
node scripts/benchmark-ipc.mjs --extended
```

The [script](../../../../../scripts/benchmark-ipc.mjs) records three workloads: keyless health, empty keyless snapshot, and a keyless snapshot containing 32 answered synthetic requests. Every workload runs 100 and 1,000 requests for each of three repetitions, using an isolated engine and database per run, ten excluded sequential warmups, and eight worker loops. A worker writes its next request only after its previous response validates. Outstanding requests never exceed eight, below the adapter's 32 waiting-request limit. The final incomplete batch has fewer outstanding requests.

The moderate fixture is created through actual `submit` IPC and the real Pi Durable engine using a deterministic localhost SSE provider, a synthetic key, 1,000 ASCII input characters and 1,000 ASCII answer characters per request. Preparation waits for all 32 committed answers, performs graceful shutdown, and reopens the same database in a keyless engine. It never writes SQLite directly. The measured phase has no running provider or model credentials. Fixture preparation and startup/shutdown are excluded. [Platform metadata](platform.json) records the exact fixture row count, provider calls, artifact hashes and environment.

A UUID-indexed pending map validates every actual response against the strict schema, matching request UUID and type, keyless health readiness or expected snapshot row count. Moderate snapshots also validate every input and exact committed answer before the timer stops. Unknown/duplicate UUIDs, schema failures, engine errors, wrong content, or five-second request deadlines abort the whole run. No retry or sample deletion occurs. Timing uses monotonic `process.hrtime.bigint()` immediately before writing, through reading and response validation; UUID creation and JSON request serialization are excluded. Client validation and event-loop scheduling are included. Byte counts include newline.

## Recorded data

The [raw CSV](measurements.csv) contains all 9,900 timed responses. [Summary JSON](summary.json) contains all 18 runs, nearest-rank p50/p95, extrema, exact response sizes and error rates. All responses passed validation: zero errors and an observed error rate of 0. Health requests are 100 bytes and responses 204 bytes. Snapshot requests are 102 bytes; empty responses are 298 bytes and moderate responses 68,297 bytes. The following table shows the 1,000-request runs; the raw and summary files also retain every 100-request run.

| Workload | Repeat | p50 ms | p95 ms | Min ms | Max ms |
| --- | --- | --- | --- | --- | --- |
| health-small | 1 | 0.093709 | 0.207542 | 0.036875 | 1.668875 |
| health-small | 2 | 0.107167 | 0.312917 | 0.024292 | 1.379416 |
| health-small | 3 | 0.103083 | 0.332416 | 0.026833 | 1.417500 |
| snapshot-small | 1 | 0.340417 | 0.643292 | 0.121500 | 1.857167 |
| snapshot-small | 2 | 0.339250 | 0.874917 | 0.100667 | 2.973041 |
| snapshot-small | 3 | 0.398834 | 1.448125 | 0.111791 | 4.434459 |
| snapshot-moderate | 1 | 3.630416 | 5.462875 | 1.566708 | 12.380709 |
| snapshot-moderate | 2 | 3.442084 | 5.124208 | 1.025500 | 15.766792 |
| snapshot-moderate | 3 | 3.331375 | 4.649250 | 0.961292 | 6.343208 |

## Limits

This is a warm IPC measurement from a Node client, not the Rust GUI client. Health reports in-memory readiness; snapshots call the real engine snapshot path and read committed state. Moderate results include more SQLite work, JSON processing, pipe traffic and client validation than health, but no profiler separates those costs or identifies a limiter. Do not infer the cost of any individual component from the combined round trip.

Background native PoC testing may affect timings; recorded load averages disclose environmental noise. Power state was not measured. Runs occur in workload order and three repetitions cannot support fine statistical comparisons. The [serial health evidence](../README.md) remains a separate workload with its own current hashes and samples. There is no pre-PoC native baseline, so no performance improvement or regression claim follows from these numbers.
