# 0.3.0 release checklist (WIVYN-177)

The agent prepares and verifies main. The Owner packages, installs, tags, publishes and accepts Stable after actual use. Do not infer Owner acceptance from fixture checks.

## Upgrade order — Owner only

1. Quit Stable 0.2.0 and its core. It still reads the retired home files while running.
2. Run the exact deletion commands in the [retired path inventory](archive/030-LEGACY-CLEANUP.md). The inventory is derived from repository history, not from inspecting Stable. Discard old file memory and indexes without import or backup; preserve configuration, Skills, project bindings, conversations and the new mind stores.
3. Review the verified main commits and package/install 0.3.0 using the established Owner release procedure. The packager reads the root version and stamps the commit and numeric build metadata. The agent does not invoke Stable or Nightly packaging, install an app, create a tag or publish.
4. Start Stable and use it: send and complete a real task, reopen the app, inspect 脉络/记忆/修枝 as records form, follow evidence to its turn, and assess presence, rewind and explorations during normal use. An empty learned self/memory at birth is expected.
5. Record actual acceptance in WIVYN-177. Until then the issue stays In Review. Nightly is isolated and never seeds mind state back into Stable.

## Verification record

The closeout runs these checks against temporary synthetic stores, with no real model requests:

```bash
pnpm typecheck && pnpm test && pnpm build && pnpm run docs
pnpm smoke
(cd apps/macos/WivynKit && swift test)
xcodebuild -project apps/macos/Wivyn.xcodeproj -scheme Wivyn -configuration Debug build
pnpm smoke:gui
```

Results and checked source revisions are recorded in the WIVYN-177 completion comment. GUI smoke uses the UITest bundle and temporary home/data/cwd with a loopback provider. It establishes the journeys it exercises; the Owner's Stable experience remains separate.

The retired filename search must find matches only in ADRs and `docs/archive/`. Source has no file-memory store, importer, compatibility methods or retired consolidation module. The unused internal Skill drafting API and desktop wire methods and unused pin reordering are removed; generated Swift follows the remaining contracts. SQLite migration/journal recovery and the ADR-0020 conversation migration remain active durability behavior.

## Model baseline and deferred work

Luna/Terra are placeholder-model baselines. Backbone has 6/10 complete sequences; different-experience and alternate-mind measurements remain incomplete. Those observations and original failed samples remain in [EVALS](EVALS.md); replacement-model evaluation belongs to WIVYN-223 and does not block this release. No real-channel seed or new live evaluation is part of WIVYN-177.

Natural long-term quality, general GUI performance/footprint and OS cold startup have no new claim from this closeout. Owner daily use is still required.
