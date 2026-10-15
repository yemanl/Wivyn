# Issue #41 — concurrent isolated Electron verification

Measured 2026-10-15 on PR #42, starting at `dbd0588d55de52c11e45b345a542b3db8c64b301`.
The production runner, Dockerfile, seccomp profile and Electron fixtures are
unchanged. Only concurrent runner regression coverage and documentation are
added. No worktree manager, scheduler, queue or shared mutable image tag is added.

## Method and environment

Host: macOS 27.0.1 (26A434), Apple Silicon arm64, 10 CPUs, 16 GiB physical RAM;
Node 22.22.3 / pnpm 10.6.0. OrbStack 2.2.4 (2020400), Docker client/server
29.8.2, context `orbstack`, native Linux aarch64, 10 CPUs / 8,392,605,696 bytes
(7.816 GiB) daemon memory. All runs used the same daemon ID:
`f309a2e5-931b-4fd0-8d64-eb17da764dca`.

Two detached validation worktrees at the PR head were used:
`/tmp/wivyn-41-concurrent-a` and `/tmp/wivyn-41-concurrent-b`.
The third run used the existing PR worktree at
`/Users/yem/Developer/personal/side-projects/Wivyn` with the regression/docs changes.
These temporary validation worktrees were removed after their exports were
retained in the PR worktree; no product worktree management was added.

In each worktree the actual command was:

```sh
pnpm e2e:isolated
```

A temporary host observer launched independent commands, retained stdout/stderr
and process exit codes, and sampled only their recorded container names. The
first pair started less than 2 ms apart. Each run built its own unique image tag
using ordinary shared Docker caching, then executed the existing real Electron
suite. No tests were skipped, removed or relaxed.

The observer used these Docker checks for each exact invocation identity:

```sh
docker inspect <recorded-container-name>
docker stats --no-stream --format '{{json .}}' <recorded-container-name>
docker exec <recorded-container-name> sh -c 'readlink /proc/1/ns/pid /proc/1/ns/ipc /proc/1/ns/mnt /proc/1/ns/net'
docker exec <recorded-container-name> sh -c 'ps -eo args; find /tmp -maxdepth 2 -type d -name "wivyn-electron-*"'
# After that invocation has exited; both must report no such object/image:
docker inspect <recorded-container-name>
docker image inspect <recorded-container-name>:local
```

A synthetic `/tmp/<own-container-name>` marker was created inside each container.
Listing `/tmp/wivyn-e2e-*` showed only that container's marker. Namespace IDs,
Xvfb command/Xauthority paths, Electron user-data paths, configuration, sampled
stats, results, report hashes and cleanup checks are retained in
[the machine-readable evidence](concurrency.json). Monitoring samples were
sequential across containers, approximately every 4–9 seconds per round; CPU
and RAM are approximate samples, not synchronized peaks or capacity guarantees.
Docker CPU 100% represents approximately one logical CPU. Docker stats excludes
host macOS applications and BuildKit worker resource usage.

## Failure survival probe

The second pair retained all 27 baseline scenarios. Worktree A temporarily added
`zz-concurrency-probe.spec.ts`, imported the unchanged real `desktop` fixture,
launched keyless Electron, captured a screenshot and deliberately failed
`expect('intentional failure to verify independent cleanup').toBe('pass')`.
Worktree B temporarily added a final test which launched real keyless Electron,
held its window for 45 seconds, then asserted the Wivyn heading remained visible
and captured `concurrent-survivor-after-peer-failure.png`. Its timeout was 90
seconds. These temporary probes were removed after verification and are not
part of the delivered suite.

This deliberately stretches the peer's lifetime so the observer can verify that
A has exited and removed its container/image while B is still running. B then
must finish its remaining real Electron assertion and export a passing report.
Both exit codes and complete failure/success reports are retained independently.

## Regression coverage and checks

`node --test scripts/e2e-isolated.test.mjs`: 11/11 pass, including two new
concurrency cases. Each starts two real Node runner processes, with either
separate synthetic worktree roots or one shared root. A temporary fake Docker
CLI holds both at a start barrier. The test releases one with container exit 9,
waits for its cleanup, confirms the other is still active with its image intact,
then releases the survivor with exit 0. It asserts different UUID container
names, different build tags, distinct artifact directories, report ownership,
recorded result codes, exact per-run stop/remove calls and image removal. It
rejects global prune/all calls. All temporary resources are removed.

These are lightweight command/cleanup regressions, separate from the actual
OrbStack/Electron executions below. `pnpm test` passes 153 core + 14 script tests;
`pnpm typecheck`, `pnpm run docs` and `git diff --check` pass. Container
executions perform the real workspace builds.

## Practical constraints and limits

Five unrelated containers were already running, using approximately 343 MiB in
the initial Docker sample; they were left untouched. Host memory free percentage
was 34% before verification and 31% during the second pair. Existing host swap
usage was approximately 12 GiB when checked during the second pair; this is a
busy development machine, not an unloaded benchmark. Docker's 7.816 GiB ceiling
is shared with those workloads and build processes. No speedup, hardware sizing
recommendation or saturation limit is inferred from one execution of each case.

Leave headroom for builds, macOS and the owner's applications. A private 1 GiB
shared-memory filesystem does not reserve 1 GiB per container, and the runner
sets no per-container RAM/CPU limit. Cold dependency downloads and cache misses
can cost more time, memory and disk than these cached builds. Artifacts and
normal Docker layer caches remain until deliberately removed; cleanup of an
invocation removes its container and image tag only. Five concurrent runs were
not attempted.

No native macOS Electron, host GUI automation, host display/socket mount, host
clipboard read/write, or global Docker cleanup was used. Configuration/process
checks demonstrate container separation; subjective owner focus/input observation
and a consent-based clipboard sentinel remain unverified. Linux E2E does not
certify native macOS IME/accessibility, OS integration, packaging or signing.
Intel/amd64, sustained stress, SIGKILL/power loss and daemon failure under load
were not exercised in this concurrency follow-up.

## Actual concurrent results

All seven executions used different UUID container names, different image tags
and different host artifact directories. Each real report has zero skipped or
flaky tests. The single unexpected result is the deliberate failure probe.

Retained paths below are relative to `e2e-artifacts/concurrency-20261015/` in
the PR worktree; each contains `environment.json`, `result.json`, logs, the
JSON/HTML reports, screenshots and traces. Original worktree paths and full
container IDs/image tags are in the JSON evidence. Reports/traces are local
ignored artifacts; the compact measurements and hashes are committed.

| Batch / worktree | Container ID (prefix) | Passed / failed | Exit | Suite seconds | Retained artifacts |
| --- | --- | --- | --- | --- | --- |
| two-pass / A | `69286e41b8f5` | 27 / 0 | 0 | 74.596 | `two-pass/0/` |
| two-pass / B | `67931b205b7f` | 27 / 0 | 0 | 73.599 | `two-pass/1/` |
| failure-survivor / A | `dd87b7368cca` | 27 / 1 | 1 | 65.046 | `failure-survivor/0/` |
| failure-survivor / B | `2319396f1f14` | 28 / 0 | 0 | 109.809 | `failure-survivor/1/` |
| three-pass / A | `4099c127584e` | 27 / 0 | 0 | 76.353 | `three-pass/0/` |
| three-pass / B | `5ab73f6408e0` | 27 / 0 | 0 | 76.860 | `three-pass/1/` |
| three-pass / PR | `b4145f1157a8` | 27 / 0 | 0 | 74.331 | `three-pass/2/` |

The first baseline pair passed 27/27 each. The failure pair returned exit 1
for A (27 baseline passes + one intentional failure), while B returned exit 0
(27 baseline passes + the held-window assertion). Eleven observer rounds
record A’s container absent after its runner exited, with B still running;
A’s tag inspection also confirms removal. B’s final screenshot/report
demonstrates that its real Electron window remained usable after A’s cleanup.

All three baseline suites passed 27/27. The third invocation started 15 seconds
after the first pair; independent builds overlapped. Recorded Docker events
show all three containers simultaneously alive for approximately 84 seconds,
from the last `start` until the first `die`. The first `die` has exit code 0
and precedes the last peer’s successful `die` by 1.265 seconds. These event
timestamps demonstrate successful completion while a peer was still running.
The failure batch separately proves complete cleanup while a peer remains active
for a long enough interval to observe repeatedly.

For every invocation, final exact-name container and image inspections return
exit 1 with `no such object` / `No such image`. No OOM flag was observed.
All HTML reports exist; JSON hashes differ across runs. Each baseline run has
235 PNGs and 138 trace ZIPs across its exports (including attachment/report
copies); each probe run has 239 PNGs and 141 ZIPs. All 972 exported ZIPs pass
CRC validation. The temporary probes are removed; the baseline suite remains
unchanged. Namespace IDs differ within each concurrent batch, with kernel
namespace ID reuse after earlier containers exit being normal. Xvfb `:99`
uses a different Xauthority directory per container. Marker/profile/data paths
and empty host mounts confirm independent writable filesystems.

| Batch | Largest sampled CPU sum | Largest sampled RAM sum | Per-container sampled RAM maxima |
| --- | --- | --- | --- |
| two-pass | 494.33% | 1369.3 MiB | 859.6 MiB, 685.1 MiB |
| failure-survivor | 722.89% | 1479.4 MiB | 697.0 MiB, 955.5 MiB |
| three-pass | 652.26% | 1965.2 MiB | 694.6 MiB, 686.9 MiB, 676.1 MiB |

These maxima may come from different rounds, and each round samples containers
sequentially. They are neither aggregate host peaks nor evidence that a third
run reduces CPU/RAM demand. Three concurrent runs completed on this machine;
that does not establish sustained capacity or support five concurrent runs.

Artifact inspection example (opens only on deliberate operator invocation):

```sh
pnpm exec playwright show-report e2e-artifacts/concurrency-20261015/three-pass/2/playwright-report/desktop
```
