# ADR-0020: Package Core with the app and isolate runtime channels

> **Accepted** Keep Stable independent of the checkout and separate from test data.

## Decision

Bundle the pinned Node executable, production Core and native helpers in installed apps.
Verify the payload and sign inside out. Stage installation separately because a live process
can still need files from the running bundle. Keep local signing identity stable across builds.

Give Stable, Nightly, Dev and UITest distinct identities, homes and data directories.
Check resolved paths and take exclusive locks. Avoid inheriting checkout configuration in
installed builds. Recover the login shell's executable search path with a bounded wait.

Use an explicit one-way export for Nightly seeding. Copy selected home assets and coordinate
the participant snapshots with the mind journal so replay can recover the exported state.
Keep ordinary conversation data separate. A blank seed still copies configuration.

## Consequences

Each channel needs its own setup. Channel isolation protects Wivyn-owned data from accidental
mixing. Tools can still reach files accessible to the owner. See [storage](../architecture/storage.md)
and [owner release operations](../guides/release.md).

This decision covers app packaging. The earlier objection to declarative capability bundles
remains an [open question](../architecture/extensions.md#decision-gap).
