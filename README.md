# Wivyn

*Grows with you.*

Wivyn is a personal agent for the owner's Mac. It combines conversation, coding and day-to-day planning
in a native desktop app. Conversations and learned state live locally. Model calls and configured services
can send data off the Mac.

Wivyn can edit files, execute shell commands and use the network with the owner's privileges without
approval prompts. Start with a disposable project. A conversation rewind cannot undo every external effect.

## Run the app

Follow [First launch](docs/guides/getting-started.md) for prerequisites and model setup.
With the toolchain installed, run from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm build
open apps/macos/Wivyn.xcodeproj
```

Run the **Wivyn** scheme on **My Mac**. Debug uses the development channel.
For a preview without a model or Core process, add `-design YES` to the scheme's Run arguments.

## Find your way

- [Product](docs/PRODUCT.md) and [current capabilities and limitations](docs/STATUS.md)
- [Documentation](docs/README.md) and [system map](docs/ARCHITECTURE.md)
- [Development](docs/guides/development.md) and [verification](docs/guides/verification.md)
- [Agent instructions](AGENTS.md)
