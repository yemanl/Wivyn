# Temporary MonoCode-inspired desktop shell

> **Superseded (2026-10-21)** by the [desktop redesign baseline](design/README.md). The visual spec below is historical. The "Preserved interaction and truth" section still applies to the redesign.

Status: **Issue #18 implemented on Draft PR #16, unmerged; quick owner review pending.** The owner superseded the unapproved Reading Workbench directions from Issues #15/#17. This is one practical styling iteration, not final Wivyn UI/UX. After acceptance, proceed to [Issue #19](https://github.com/Yeman-sker/Wivyn/issues/19) for Pi Durable read-only tools, directory authorization, recovery and offline evaluations. Prioritize functionality and reliability; redesign UI/UX after the Agent is useful.

## Reference and implementation

Reviewed MonoCode's [README/public screenshot](https://github.com/hardbeat920/monocode/tree/904289f497f7f87fa5cdb604ceeef1b16fe1deaf), [CSS](https://github.com/hardbeat920/monocode/blob/904289f497f7f87fa5cdb604ceeef1b16fe1deaf/src/styles/index.css) and [TitleBar](https://github.com/hardbeat920/monocode/blob/904289f497f7f87fa5cdb604ceeef1b16fe1deaf/src/app/shell/TitleBar.tsx) at pinned `904289f497f7f87fa5cdb604ceeef1b16fe1deaf` (MIT). The reference uses neutral surfaces, compact context tabs, thin work-area separators and a bordered bottom composer. Wivyn implements those ideas independently in its existing CSS and React shell, without copying upstream code, assets, branding or host APIs.

Dark surfaces are `#171717` / `#1c1c1c` / `#222222`, with neutral text and a restrained focus cue. System light mode remains neutral and readable. Typography is 14px system text, with denser turn spacing and a wider reading column. The 42px context bar (40px compact) shows Wivyn, the single actual Conversation and Info. Conversation is a context label, not a fabricated switcher. There is no rail, project tree, terminal, tool panel, settings or model picker. Electron's native titlebar and security settings stay intact.

`main.tsx` retains the composer and Info disclosure; `Transcript.tsx` retains the independent scroller; `useConversation.ts` is unchanged. The stylesheet is intentionally small and replaceable. No new dependency, Engine, Pi Durable, SQLite, DTO, IPC or process change is required.

## Preserved interaction and truth

- One persisted root conversation; plain selectable model text, no untrusted HTML.
- The textarea starts at 53px, grows through native `field-sizing: content` to `clamp(53px, 18dvh, 126px)`, then scrolls internally; 4,000-character limit, clipboard paste, Enter/Shift+Enter and synthetic composition/229 guard remain.
- One neutral keyboard outline, forced-color Highlight focus, reduced-motion support and anchored Send/status.
- Polling does not jump the transcript. Durable updates follow only when near the bottom; Latest messages returns to the end. Reading position survives draft growth and theme changes.
- Pending means admitted input awaiting a committed answer. Failed means no answer saved. ACK alone creates no answer. Unknown admission retains the original draft/UUID for reconciliation or same-ID retry. Keyless history and disconnected ordinary drafts remain readable/editable as before.
- Info retains the real persisted conversation ID and explains local storage plus possible transmission of messages and conversation context to the configured online model provider. No offline-only or encryption promise.

## Evidence and limits

[Six current actual Electron screenshots and validation](evidence/issue-18/README.md) show both themes at 900×700 and 760×560 plus pending/failure. The [Issue #15 gallery](evidence/issue-15/README.md) and [Issue #17 gallery](evidence/issue-17/README.md) remain historical, superseded visual evidence. [E2E](E2E.md) describes the real Harness/SQLite fixtures and CI.

All ten existing Playwright Electron scenarios retain their substantive assertions; exactly one current Conversation context is also checked. Captures are Electron client-area screenshots, excluding the OS titlebar, using isolated synthetic offline fixtures. No private transcript, SQLite or real provider key is committed.

Physical OS Pinyin candidate/commit, screen readers, Windows certification, installers/signing and 1k/10k performance remain unverified. This styling iteration makes no speed or model-quality claim. Ordinary drafts survive disconnect while open, not quit; ambiguous submissions retain existing restart recovery. Automatic Engine restart and crash-lock reclamation remain out of scope.

Keep PR #16 Draft and unmerged. Request one quick review of the temporary shell, then return to Agent functionality.
