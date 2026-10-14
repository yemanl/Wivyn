# Final local verification

The logs are from the final source and release executable documented in the parent report. Repository/home paths are replaced with placeholders. They contain synthetic fixtures and fixed safe errors, not live credentials.

| Check | Command | Result / log |
| --- | --- | --- |
| Existing Node checks | `pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm test`, `pnpm smoke`, `pnpm build` | Passed; [combined log](final-all-pnpm.log) includes 13 Node tests and three lifecycle tests |
| Bundle and documentation | `pnpm bundle-check`, `node scripts/check-docs.mjs` | Passed in combined log and [final docs log](final-docs.log); original typo `bundle:check` exited 254 before successful correction |
| Rust format | `cargo fmt --manifest-path apps/desktop/Cargo.toml -- --check` | Exit 0; [log](final-cargo-fmt-check.log) |
| Rust tests | `cargo test --locked --manifest-path apps/desktop/Cargo.toml -j 2` | 13 passed; [log](final-cargo-test.log) |
| Release build | `cargo build --release --locked --manifest-path apps/desktop/Cargo.toml -j 2` | Exit 0; [log](final-cargo-build.log) |
| Demo env-file symlink refusal | Synthetic marked temp directory with existing symlink at demo env path | Refused with EEXIST, target unchanged, no engine lock; [log](final-node-demo-symlink.log) |

Upstream build warnings remain visible. These local results do not establish hosted CI success or GUI portability beyond the reference Mac.

The first hosted macOS job stopped at format because the minimal rustup toolchain lacked `cargo-fmt`. CI now explicitly installs the `rustfmt` component alongside Rust 1.98.1. This fixes runner provisioning without changing the measured native executable. Hosted test/build results are inspected separately.
