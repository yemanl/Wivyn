# Wivyn Feature Map (User-Facing Runtime Verification Atlas)

A shared vocabulary between the owner, agents, and `cua-driver` runtime verification scripts.
Every backticked accessibility ID in the **Accessibility ID** column is statically verified by `pnpm check:guardrails` (`feature-map-drift`) against `apps/macos/Wivyn/**/*.swift` so this map cannot silently drift.

## 1. Navigation & Sidebar

| Feature | User-Visible Location | Accessibility ID |
| --- | --- | --- |
| New conversation | Sidebar top action button | `sidebar.newConversation` |
| Conversation row | Sidebar list / project group item | `sidebar.conversation.<id>` |
| Open Mind page | Sidebar footer navigation | `sidebar.mind` |
| Open Settings | Sidebar footer navigation | `sidebar.settings` |
| Return from Settings | Settings sidebar header | `settings.back` |
| Switch Settings section | Settings sidebar section list | `settings.section.<rawValue>` |

## 2. Start Page & Conversation Transcript

| Feature | User-Visible Location | Accessibility ID |
| --- | --- | --- |
| Waking presence line | Blank conversation start page | `start.presence` |
| First-run configure CTA | Unconfigured start page banner | `start.configureModel` |
| Load older transcript page | Top of paginated conversation | `conversation.loadOlder` |
| Owner message bubble | Transcript user turn | `transcript.owner` |
| Owner image attachment | Transcript user image thumbnail | `transcript.owner.image` |
| Prose inline image | Assistant Markdown image block | `prose.image` |
| Link preview card | Assistant Markdown URL preview | `transcript.linkPreview` |
| Live agent activity indicator | In-flight trace header | `trace.liveIndicator` |
| Image generation card | Trace image-gen tool output | `trace.imageGeneration` |
| Turn failure notice | Failed turn footer | `transcript.failureNote` |
| Retry failed turn | Failed turn action button | `transcript.retryFailedTurn` |
| Stopped turn notice | Cancelled turn footer | `transcript.stoppedNote` |
| Turn file-changes capsule | Settled turn footer | `transcript.turnChanges.<requestId>` |
| Rewind from turn changes | Turn changes capsule action | `transcript.turnChanges.rewind.<requestId>` |
| Rewind from owner turn | Owner message hover toolbar | `transcript.rewind.<requestId>` |
| Selection pill: Quote | Text selection floating bar | `selectionPill.quote` |
| Selection pill: Copy | Text selection floating bar | `selectionPill.copy` |

## 3. Composer, Interactive Cards & Rewind

| Feature | User-Visible Location | Accessibility ID |
| --- | --- | --- |
| Main text input | Bottom composer NSTextView | `composer.input` |
| Send / Stop seal button | Composer right rail | `composer.seal` |
| Steer in-flight run | Composer busy send control | `composer.steer` |
| Answering-question indicator | Composer banner during `ask_owner` | `composer.answeringQuestion` |
| Quote bar & dismiss | Composer top quote strip | `composer.quoteBar`, `composer.quote.dismiss` |
| Plan mode toggle | Composer left toolbar | `composer.planMode` |
| Workspace Git capsule | Composer left toolbar | `composer.git` |
| Background processes capsule | Composer left toolbar | `composer.processes` |
| Kill background process | Processes popover row | `processes.kill.<id>` |
| Active LSP capsule | Composer left toolbar | `composer.lsp` |
| Ask-owner option button | Interactive Ask card | `ask.option.<index>` |
| Start plan execution | Plan card primary button | `plan.start` |
| Confirm rewind | Rewind sheet primary button | `rewind.confirm` |
| Erase mind during rewind | Rewind sheet toggle | `rewind.eraseMind` |

## 4. Mind Page

| Feature | User-Visible Location | Accessibility ID |
| --- | --- | --- |
| Switch Mind facet (thread / memory / prune) | Mind top segmented control | `mind.facet.<rawValue>` |
| Trigger Sleep now | Mind header when awake | `mind.sleepNow` |
| Memory evidence link | Memory detail pane | `mind.memory.evidence` |
| Forget memory & confirm | Memory detail pane | `mind.memory.forget`, `mind.memory.confirmForget` |
| Revert mind changeset | Prune/journal row action | `mind.prune.revert` |
| Open exploration read-only | Thread explorations list | `mind.exploration` |
| Resume paused exploration | Exploration row action | `mind.exploration.resume` |

## 5. Settings (Models, Tools, General, Appearance)

| Feature | User-Visible Location | Accessibility ID |
| --- | --- | --- |
| Connect Magpie shortcut | Empty Models page | `models.connectMagpie` |
| Configure gateway (empty / existing) | Models page header | `models.emptyConfigureGateway`, `models.configureGateway` |
| Sync gateway models | Models page header | `models.syncGateway` |
| Remove model from active list | Models list row | `models.remove.<id>` |
| Gateway form inputs | Gateway sheet | `gateway.name`, `gateway.baseUrl`, `gateway.apiKey` |
| Gateway sync / test / save | Gateway sheet actions | `gateway.sync`, `gateway.test`, `gateway.save` |
| Install plugin / toggle plugin | Plugins settings header & list row | `plugins.install`, `plugins.toggle.<id>` |
| Ask Wivyn to write a Skill | Skills settings header | `skills.askForSkill` |
| Save / clear Web search config | Web settings footer | `web.save`, `web.clear` |
| Toggle LSP server | LSP settings list | `lsp.toggle.<id>` |
| Notifications / Menu bar / Quiet hours | General settings | `general.notifications`, `general.menuBar`, `general.quietHours` |
| Global hotkey & Quick Panel | General settings | `general.hotKey`, `general.hotKeyQuickPanel`, `general.hotKeyCombo` |
| Exploration token budgets | General settings | `general.explorationPerRun`, `general.explorationDaily` |
| Channel home / data paths | Appearance settings | `appearance.channelHome`, `appearance.channelData` |

## 6. Reusable Verification Commands

- Full background GUI smoke (11 end-to-end journeys, zero focus steal):
  ```bash
  pnpm smoke:gui
  ```
- Ad-hoc isolated window inspection / screenshots via the reusable CLI:
  ```bash
  pnpm verify:app -- --design --snapshot-tree
  ```
