# ADR-0014: Run one agent kernel with the owner's authority

> **Accepted** Pi Durable owns execution. Tools act with the owner's privileges.

## Decision

Use Pi Durable as the only kernel for foreground and background agent work. A second loop for
another client or type of task would have to reproduce admission, tool execution and recovery.
Integrate behavior through the [fixed Core](0019-native-core.md) and its typed module APIs.

Give the agent real access to files, commands and network services. Do not add approval prompts,
permission brokers or blanket capability limits. The agent can ask the owner to resolve ambiguous
intent. A question must not become a routine authorization step.

## Consequences

A task can have effects beyond the project directory. Planning and read-only exploration have
specific tool sets. Neither a selected directory nor conversation rollback is a security boundary.
Expose what changed and the [limits of recovery](../architecture/conversations.md#fork-and-rewind).
