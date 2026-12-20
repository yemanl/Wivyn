# Native app

[First launch](../../docs/guides/getting-started.md) covers real and sample modes.
The shared Wivyn scheme builds the SwiftUI/AppKit target and its local WivynKit package.

## Follow the UI

| Task | Entry |
| --- | --- |
| Window and navigation | [WivynApp](Wivyn/WivynApp.swift), [ContentView](Wivyn/ContentView.swift), [Sidebar](Wivyn/Sidebar.swift), [WivynHeroEntry](Wivyn/WivynHeroEntry.swift), [EyeTracker](Wivyn/EyeTracker.swift), [SidebarOwnerDock](Wivyn/SidebarOwnerDock.swift) |
| Start Core and route events | [CoreCommand](Wivyn/CoreCommand.swift), [Session](Wivyn/Session.swift), [Core client](WivynKit/Sources/WivynKit/Core.swift) |
| Send and reconcile a message | [Messaging](Wivyn/Session+Messaging.swift), [Live projection](WivynKit/Sources/WivynKit/ConversationLive.swift) |
| Render text and tool activity | [ConversationView](Wivyn/ConversationView.swift), [PersonalConversationBubbles](Wivyn/PersonalConversationBubbles.swift), [Prose](Wivyn/Prose.swift), [TraceView](Wivyn/TraceView.swift) |
| Inspect mind & schedule companion | [WivynRightSidebar](Wivyn/WivynRightSidebar.swift), [WivynMindDrillInView](Wivyn/WivynMindDrillInView.swift), [MindPage](Wivyn/MindPage.swift), [MindStore](Wivyn/MindStore.swift) |
| Locate named UI surfaces | [Feature map](../../.wivyn/feature-map.json) |

## Make a change

Keep rendering and system controls in `Wivyn/`. Put reusable projection and transport logic in WivynKit.
Change IPC through [protocol](../../packages/protocol/README.md). Keep stored credentials, SQLite and agent
execution in Core.

Use the [native design rules](../../docs/design/README.md) and the [verification guide](../../docs/guides/verification.md).
The owner accepts UI changes in the running app.
