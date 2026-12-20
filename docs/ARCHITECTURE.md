# System map

Wivyn has two processes. The native app owns interaction. Core owns agent execution and persistent
agent state. [Product](PRODUCT.md) explains the experience these boundaries support.

```text
SwiftUI and AppKit
        │
     WivynKit   ← generated Swift types
        │                  ↑
        │ stdio      protocol schemas
        │                  ↓
    Core runtime → module methods and events
        │                     │
    Pi Durable         module APIs and tools
        │                     │
    conversations      module stores and home files
```

## Follow a request

1. [Session](../apps/macos/Wivyn/Session.swift) coordinates native state. WivynKit starts Core as a
   child process and matches replies by call ID. Events can arrive between replies.
2. [Core transport](../apps/core/src/runtime/channel.ts) accepts a JSON object per line.
   [Runtime](../apps/core/src/runtime/runtime.ts) routes the call to a named module. Logs use stderr.
3. [Conversations](architecture/conversations.md) admits a submission by request ID. Pi Durable runs
   the turn with the installed modules' prompt sections, tools and hooks.
4. While the turn runs, activity supplies live details. Snapshots let the app reconcile after a missed
   event or a restart. [Mind](architecture/mind.md) can keep working after the turn settles.

## Boundaries that matter

- The app has no database, provider secret or Pi Durable dependency. Cross the process boundary through
  [protocol contracts](../packages/protocol/README.md). Keep credentials out of replies and logs.
- Only Core opens and writes the agent's SQLite stores. Distinguish authoritative records from derived
  indexes before changing [storage or recovery](architecture/storage.md).
- Core installs a [fixed table](../apps/core/src/modules/index.ts) in order. Modules communicate through
  typed APIs in the runtime context. Keep module implementations out of the runtime.
- The agent can act with the owner's privileges. A read-only planning or exploration mode limits tools
  for that task. There is no general permission broker.
- [Extension files](architecture/extensions.md) can contribute capabilities. The existing bundle
  manager conflicts with one accepted decision. See the [decision gap](architecture/extensions.md#decision-gap).

## Locate a change

| Concern | Start here |
| --- | --- |
| Window, composer, native transcript, settings | [macOS map](../apps/macos/README.md) |
| Startup, tools, prompt construction, module tests | [Core map](../apps/core/README.md) |
| An RPC, event or module folder | [Generated registry](reference/protocol.md) |
| Gateway, Skills, MCP or Web | [Configuration](guides/configuration.md) |
| Visual rules and assets | [Native design](design/README.md) |
| Technical rationale and exceptions | [Decision index](DECISIONS/README.md) |
