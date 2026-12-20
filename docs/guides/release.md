# Prepare a macOS release

Only the owner packages, installs, seeds real channels, tags, publishes and accepts a release.
An agent can verify the checkout and report evidence. Do not operate on personal channel data
during routine development.

## Check the candidate

1. Identify the clean revision and root package version. Review changes to the protocol, stored
   configuration and migrations since the installed version.
2. Prepare both arm64 [LayerFS helpers](getting-started.md#enable-parallel-project-work).
   Retain the resolved upstream commit with the build evidence. The [packager](../../scripts/package-macos.ts)
   verifies and copies both binaries.
3. Run [verification](verification.md) including native checks. Report failures and missing evidence.
4. Check [channel isolation](../architecture/storage.md) and [gateway migration](configuration.md).
   Keep a private backup before changing an existing installation.

## Owner operations

- `pnpm app:nightly` and `pnpm app:stable` build self-contained bundles, sign and verify them,
  then stage installation into Applications. Confirm the intended channel before starting.
  See [the packager](../../scripts/package-macos.ts) and [bundle policy](../DECISIONS/0020-packaging-and-channels.md).
- Optional `pnpm nightly:seed` replaces selected Nightly configuration and Skills from Stable and
  exports four coordinated mind databases. It can copy private state and keys. Quit Nightly first.
  `--blank` still seeds configuration but moves existing Nightly mind databases aside without
  importing Stable mind state. No reverse sync. See [seed implementation](../../apps/core/src/runtime/seed.ts).
- Launch the installed channel. Confirm its identity, send a real task, quit and reopen the conversation.
  Check any changed behavior under normal use before accepting the build or publishing.
