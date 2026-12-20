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
