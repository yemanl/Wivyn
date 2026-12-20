# Measure mind activation

Run from the root with the pinned Node version. The [runner](../../../scripts/bench-mind.ts)
uses temporary SQLite databases and a synthetic graph. Choose a fresh output path.

```sh
pnpm bench:mind --sizes 10000,50000 --seed 140 --samples 500 --warmup 100 --output /tmp/wivyn-mind-benchmark.json
```

Repeat on the same machine with the same seed, graph density, hub share, sample count and warm-up.
Compare lexical retrieval, diffusion and scoring separately. The [prototype](activation.ts)
excludes native IPC, real users and most production admission work. Treat RSS deltas separately
from peak memory. See [evaluation guidance](../../README.md) for reporting.

## Evidence by question

| Question | Recorded measurements |
| --- | --- |
| Prototype vs integrated paths | [Prototype](results/2026-11-14.json), [activation](results/activation-production.json), [pre-turn](results/inner-production.json) |
| What changed in cue weaving? | [First](results/weave-1536-first.json), [final](results/weave-1536-final.json), [before profile](results/weave-183-profile-before.json), [candidate](results/weave-183-candidate.json) |
| Was the long pause reproduced? | [First five](results/weave-183-first-five.json), [next five](results/weave-183-five-processes.json), [twenty runs](results/weave-183-twenty.json), [traces](results/weave-183-twenty-traces.tar.gz), [decision](../../../docs/DECISIONS/0023-bounded-cue-weaving.md) |
| How did startup recovery affect latency? | [Background verification](results/digests-background.json), [startup](results/digests-recovery.json), [turn input](results/inner-recovery.json) |
| What happens as history grows? | [Initial 90 days](results/soak-90-days.json), [heavy cohort](results/soak-heavy.json), [archive change](results/soak-heavy-followup.json), [FTS change](results/soak-heavy-fts.json) |
| What did related evidence cost? | [Nightly estimates](results/related-episodes-soak.json), [rationale](../../../docs/DECISIONS/0026-related-sleep-episodes.md) |
