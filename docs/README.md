# Wivyn documentation

## Run Wivyn

- [First launch](guides/getting-started.md) covers the sample window and a real conversation.
- [Configure a gateway and tools](guides/configuration.md) or [look up fields and defaults](reference/configuration.md).
- [Check current capabilities and limits](STATUS.md) or [prepare a release](guides/release.md).

## Change Wivyn

- [Development and documentation](guides/development.md) · [Verification](guides/verification.md) · [Evaluations](../evals/README.md)
- [Product intent](PRODUCT.md) · [Native design](design/README.md)
- [System map](ARCHITECTURE.md) · [Module and protocol reference](reference/protocol.md)
- [Core](../apps/core/README.md) · [macOS](../apps/macos/README.md) · [Protocol](../packages/protocol/README.md)

## Understand a boundary

| Question | Read |
| --- | --- |
| What happens between sending, stopping and rewinding? | [Conversations](architecture/conversations.md) |
| How do learned state, sleep and compensation interact? | [Mind](architecture/mind.md) |
| What survives a restart, and where does it live? | [Storage and recovery](architecture/storage.md) |
| How can the agent gain tools? | [Skills, tools and configuration files](architecture/extensions.md) |
| Why do these constraints exist? | [Decision index](DECISIONS/README.md) |
