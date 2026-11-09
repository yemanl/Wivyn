# ADR-0015: Names from the body of a wisteria

> **Superseded** by [ADR-0019](0019-native-core.md) (proposed, 2026-11-09): the wisteria names are retired for plain industry names, with no aliases. This record keeps the old names for history.

Status: accepted, 2026-10-23 (owner decision on [WIVYN-35](https://linear.app/yeman/issue/WIVYN-35)).

## Context

Wivyn's parts carried generic names (Engine, computer, context, contracts, renderer). The owner wants every part to express Wivyn's character — noble, calm, restrained, romantic, longing — as a romantic expression the later design builds on.

## Decision

Name the parts after the body of an old wisteria rather than its flowers, which read as too sweet: Heartwood (core process), Rings (durable log), Tendril (computer), Mien (context), Hiraeth (memory; the owner chose it over Roots), Graft (skills), Burgeon (self-written extensions), Trellis (plugin host), Vine (plugin), Pergola (desktop interface), Accord (protocol), Vesper (learning loop), Pruning (testing). The glossary (deleted in WIVYN-89) is the single source.

Packages and directories are renamed now (`apps/heartwood`, `apps/pergola`, `packages/accord`), as are the core modules and extension names. Model-facing tool names stay plain English, and storage kinds already written keep their names.

## Consequences

Import paths, build scripts and docs links change once. Historical documents keep saying Engine, renderer and contracts; the glossary maps them. The interface shows the part names in English as proper nouns (owner decision, same day): `Engine` wording becomes Heartwood, the 记忆 entry becomes Hiraeth.
