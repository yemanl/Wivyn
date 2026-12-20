# Working on Wivyn

Read [the system map](docs/ARCHITECTURE.md) and the README of each package you change.
Use [the documentation index](docs/README.md) for deeper questions. Read only the relevant topics.

## Authority

1. The owner's current request defines scope.
2. [Product intent](docs/PRODUCT.md) and [accepted decisions](docs/DECISIONS/README.md) govern design.
3. Code and tests establish current behavior. Keep [status](docs/STATUS.md) consistent with them.

If a request conflicts with an invariant, stop and describe the conflict. Flag disagreement between a decision
and the implementation. Implementation alone cannot retire a decision.

## Invariants

- Wivyn is a native macOS app. Pi Durable is the only agent runtime and kernel.
- Core installs a fixed set of modules. No runtime module host, owner module switches or dynamically loaded
  code extensions. Use plain industry names. Skills, scripts and MCP provide extension points.
  Use the [individual configuration files](docs/architecture/extensions.md). Do not add a plugin manager.
- The agent acts without approval. Do not introduce permission layers, approval flows or capability ceilings.
- Only Core owns and writes SQLite and holds provider secrets. The app knows neither Pi Durable nor the
  database schema. App and Core communicate only through the protocol.
- Identity starts with neutral code constants. Core owns learned self, memory, emotion and pulse in module
  databases. Skills and extension files belong in the channel home. Respect project Skill lookup.
- Never commit secrets, transcripts, private prompts, private memories or local databases.
- Pin dependencies except [LayerFS](docs/DECISIONS/0027-layerfs-parallel-workspaces.md), which tracks
  its upstream development branch. Obtain owner approval for new frameworks, databases, process managers
  and each third-party Swift package.
- Build native components from system controls and shared color, size and motion tokens.
  Only the owner's experience in the running app constitutes UI acceptance.

## Choose a starting point

| Change | Read next |
| --- | --- |
| UI or interaction | [Native app](apps/macos/README.md) · [Design](docs/design/README.md) |
| Core behavior | [Core](apps/core/README.md) · [Conversations](docs/architecture/conversations.md) |
| State or recovery | [Storage](docs/architecture/storage.md) · [Mind](docs/architecture/mind.md) |
| IPC or settings | [Protocol](packages/protocol/README.md) · [Configuration](docs/guides/configuration.md) |
| Measurements | [Evaluations](evals/README.md) |
| Documentation and decisions | [Maintenance](docs/guides/development.md#maintain-the-docs) |

## Delivery

- Make the smallest complete change. Leave unrelated work out. Test meaningful boundaries, durability,
  safety policies and core journeys. Avoid assertions about markup or copy alone.
- Update the affected explanation in place. Update status for user-visible changes. Record significant
  accepted decisions in an ADR. Remove obsolete guidance and resolve its incoming links in the same change.
- Run `pnpm typecheck && pnpm test && pnpm build && pnpm run docs` for every change.
  Follow [verification](docs/guides/verification.md) for additional checks and report outstanding violations.
- Work directly on `main`. Inspect the diff, commit verified changes with a descriptive message and push.
  No issue ID or tracker update is required. Report what ran, what failed and what remains unverified
  directly to the owner. Performance claims need before and after measurements.
- Only the owner releases or deploys.
