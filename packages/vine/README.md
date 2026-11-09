# @wivyn/vine

The shape of a Heartwood module: the `Vine`, `VineContext` and `VineTool` types, the `VineApis` and `ContributionPoints` interfaces a module adds its api and its points to (so `ctx.use(name)` and `ctx.contributions(point)` are typed by name), `defineVine`, and the helpers a module is written with (`defineTool`, `section`, `hook`, `Type`, `z`, `method`, `VineError`, and `promptFile` for a bounded file in a prompt section). Only the built-in modules in Heartwood import it; it is not a public plugin API ([ADR-0019](../../docs/DECISIONS/0019-native-core.md)).
