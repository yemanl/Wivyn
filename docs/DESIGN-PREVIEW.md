# Desktop workspace design preview — Issue #15

**Work in progress for owner review. The visual direction is not approved.** Built on the Electron foundation merged in [PR #14](https://github.com/Yeman-sker/Wivyn/pull/14). This preview implements [Issue #15](https://github.com/Yeman-sker/Wivyn/issues/15) in the existing local React renderer; it does not adopt rejected [PR #6](https://github.com/Yeman-sker/Wivyn/pull/6).

## Primary direction: reading workbench

One continuous conversation occupies the window. Native OS titlebar and menus stay intact. Issue #17 refines the same workbench: a 48px context bar (44px in the compact window) keeps only Wivyn and a keyboard-accessible Info disclosure. Repeated Conversation / Local history labels are removed. The UUID is inspectable without dominating the reading surface. There is no sidebar because there is only one real conversation.

The reading column is 640px including its text measure, within a 704px padded region. Messages share a left edge. Questions have slightly stronger weight; responses use ordinary paragraph typography and a restrained wisteria author label. A divider separates durable turns, rather than enclosing every utterance in a bubble. The bottom editing dock remains visible while the transcript scrolls independently. At 760×560, chrome, editor height and margins tighten; status text wraps only when needed.

System type is `-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif`. Body is 15px at 1.75 line height, composer 14px at 1.6, role labels 12px, and context/status labels 12–13px. No font files, icons package, component library or remote assets are added. The accent appears in author identification, focus and the active send control. No gradient, glass, botanical control, hero slogan or fictional capability fills the window.

| Token | Light | Dark | Role |
| --- | --- | --- | --- |
| Background | `#f3f4f6` | `#22242a` | Reading surface |
| Surface | `#fcfcfd` | `#282b32` | Editor / info disclosure |
| Chrome | `#eceef1` | `#1e2025` | Context and editing dock |
| Ink | `#262830` | `#e6e7eb` | Primary text |
| Muted | `#626670` | `#a7abb6` | Secondary text |
| Divider | `#d9dce2` | `#424650` | Structural boundaries |
| Accent | `#655080` | `#c3afd9` | Wisteria signal |
| Editor focus | `#626670` | `#a7abb6` | Single 2px neutral keyboard outline; unchanged divider border |
| Control focus | `#755497` | `#c3afd9` | 2px visible keyboard outline |
| Failure | `#934336` | `#efab9b` | Failure text / boundary |

Spacing derives from 8px; composer radius is 8px, small controls 5–6px. Calculated sRGB contrast is 13.36:1 / 12.55:1 for primary reading text (light/dark), 4.94:1 / 6.17:1 for secondary text against chrome/editor, and 6.80:1 / 7.06:1 for active send text. These are token-pair calculations, not screen-reader or whole-app accessibility certification. The darker scheme is neutral graphite, not violet-black. System `prefers-color-scheme` selects it without adding a theme picker. Forced colors preserve outlines and control borders. There is no continuous animation; reduced motion forces ordinary scrolling.

### Tradeoffs

The calm column leaves room around short replies and favors sustained reading over maximum density. Secondary labels are now at least 12px; actual legibility still requires owner review at the screenshots' native scale. Plain text preserves security and predictable copy/selection but does not format Markdown. The composer starts at 53px (about two lines) and uses native CSS `field-sizing: content` in the pinned Electron Chromium. It grows with typing, wrapping and multiline paste up to `clamp(53px, 18dvh, 126px)`, then scrolls internally. React keeps the existing controlled value without height measurements or value replacement, preserving ordinary caret/composition handling. The 4,000-character limit remains. Composer padding is reduced; status and errors remain visible. Only the enclosing form has a neutral keyboard outline, with Highlight in forced colors; the inner textarea and divider border add no second focus accent. Transcript auto-follow only runs on durable content changes while near the bottom; a Latest messages control returns from older content. The existing full-snapshot polling remains unchanged and this is not a 10k-list performance result.

## Alternative concept: compact record desk

**Concept only; not a second runnable frontend or Electron-tested result.** Use a denser neutral surface, 13px body at 1.55 line height, a 72px left role gutter, and a wider text column. Keep the native titlebar. Put connection state in the context bar and use a shorter 80px editing dock. Separate each record with a fine rule; keep the UUID in the same Info disclosure. No navigation/session rail is introduced.

```text
┌ native titlebar ────────────────────────────────────┐
│ Wivyn   Conversation                 Ready    Info │
├──────────┬─────────────────────────────────────────┤
│ You      │ Question text                           │
│ Wivyn    │ Response text at a denser reading rhythm │
├──────────┼─────────────────────────────────────────┤
│ You      │ Next question                           │
│ Wivyn    │ Saved input; awaiting completed reply   │
├──────────┴─────────────────────────────────────────┤
│ Message                                            │
│ Editable draft                          Send       │
└────────────────────────────────────────────────────┘
```

This direction emphasizes scanning many exchanges and behaves more like a technical log. Its cost is less room for prose, a role gutter that wastes space on narrow windows, and greater separation between status and the send action. The primary direction instead keeps action/status together and gives longer writing a calmer measure. Owner feedback determines whether either direction should be developed further.

## Interaction map: real state only

| Situation / source | Visible behavior | Allowed action |
| --- | --- | --- |
| Opening / no snapshot yet | Opening conversation; connecting; no fictitious history | Draft may be edited, send disabled |
| Keyless / `agent=not_configured` | Saved history readable; Model not configured | Select/copy history, edit draft; configure model externally and reopen |
| Ready, empty / `agent=ready` | No messages yet; ordinary editor | Enter or Send; Shift+Enter newline |
| Submit in flight / local `sending` | Confirming admission; normalized original text retained read-only | Wait; Send disabled only while admission call is in flight |
| Admission ambiguous / retained submission | Admission unknown; original draft read-only; empty cached history says Checking your message rather than asserting absence; safe error when call fails | Reconcile with real snapshot; connected/ready Retry admission preserves UUID and text |
| Admitted / snapshot request `pending` | User message in history; Admitted — awaiting committed answer | Continue reading or write another message; no invented partial output |
| Answered / snapshot outcome `answered` | Only the committed answer is rendered | Read/select/copy; continue conversation |
| Failed / outcome `failed` | Provider failed; no answer was saved | Send a new message; no fake retry of the failed durable request |
| Disconnected / bridge polling fails | Cached history/draft remain; Engine disconnected | Edit ordinary draft; sending disabled; reopen to reconnect |
| Recovered / matching durable request after relaunch | Same root/history; retained submission cleared only by reconciliation | Continue or same-ID retry when still absent |

ACK alone does not create a response. Pi Durable/SQLite remains authoritative. DTO validation, IPC, pending journal, process isolation, stable request ID and plain-text rendering are preserved. `useConversation.ts` holds the existing polling/admission logic; `Transcript.tsx` owns viewport behavior; `main.tsx` owns context and composer. No new database or protocol is introduced.

## Local history and provider disclosure

The footer says “Local history · Sends to configured provider” when ready. Info includes the persisted conversation ID and explains that history is stored locally, while messages and conversation context may be sent to the configured provider when using an online model. This is not an offline-only or encryption promise.

## Verification and owner checkpoint

See the [second-iteration real Electron comparisons and measurements](evidence/issue-17/README.md) and preserved [first-iteration evidence gallery](evidence/issue-15/README.md) and [E2E protocol](E2E.md). All six foundation scenarios stay present. New workspace tests cover actual nativeTheme light/dark selection, native window resizing, keyboard focus/selection/editing, Enter/Shift+Enter, synthetic composition guards, plain-text safety, independent scrolling and reading position across durable updates. Forced-color and reduced-motion media are emulated inside the real Electron renderer, not OS certification.

Screenshots are actual Electron client-area captures, excluding the OS-owned titlebar. Fixtures use isolated temporary SQLite and a deterministic local HTTP provider through the real Harness. No screenshot is a static mockup or a browser-hosted app. Only public synthetic text is committed.

Physical OS Chinese Pinyin candidate popup/commit, VoiceOver/screen readers, installer/ASAR/signing, Windows certification and 1k/10k virtualization/performance are untested. No model quality or speed improvement is claimed. Ordinary drafts survive a disconnection while open but not quit; ambiguous submissions use the existing private journal. Automatic Engine restart remains out of scope.

**Keep the PR Draft. Wait for the owner to review appearance and interaction before declaring a visual system accepted, merging, or expanding into the full product GUI.**
