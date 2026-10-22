# T-9 conversation components (Issue #130)

[Issue #130](https://github.com/Yeman-sker/Wivyn/issues/130) follows merged T-8
[#129](https://github.com/Yeman-sker/Wivyn/pull/129), base
`0c81fb64c61b9bb7caa44b24910eb0a26218885a`. This changes presentation in the
existing desktop renderer. The Engine, private IPC/DTOs, admission controller,
activity reducer, `apps/web`, native window and trusted harness remain unchanged.

## Acceptance map

| Requirement | Implementation / meaningful checks |
| --- | --- |
| AI Elements Conversation and Message, 760px reading column, shared typography, no bubbles | Transcript composes the generated components around the existing ordered requests and text-node Find highlights. Existing `.assistant-message > p` and accessible article names remain. Native `conversation-components.spec.ts` checks escaped text, computed typography/surfaces and both desktop sizes. |
| Preserve Find, per-conversation reading and ordinary updates | The current transcript controller retains offset/follow/search ownership. Conversation uses its public context/ref and target callback; its automatic target stays at the current offset. Existing Find/workspace/conversation/pin/panel tests remain mandatory. |
| Existing native steps and provisional/committed truth | ChainOfThoughtStep renders exact tool name/status in the existing list; prompt-kit SystemMessage renders the existing status. No tools, outcomes, steps or final answers are synthesized. Existing native Activity and tool journeys plus the new trace screenshot exercise the mounted result. |
| AI Elements Prompt Input with existing admission semantics | Existing controlled draft, submit handler, maximum length, Enter/Shift+Enter, readonly unknown identity and labels remain. The generated textarea additionally honors keyCode 229; native text paste remains native. Existing recovery, IME, provider-failure and staging suites stay intact. |
| Exact dependencies and mature component provenance | Official CLI generation, adaptations and removed unused rich-rendering dependencies are recorded below. Frozen renderer production listing has 105 external names and zero duplicate versions. |
| Real Electron and independent review | Typecheck, script/Activity checks and final host outcomes are recorded below. Authored tests are not a substitute for complete actual Electron evidence. |

## Component provenance and adaptations

Generation used pinned Node 22.22.3 and pnpm 10.6.0 in `apps/renderer`:

```sh
pnpm dlx shadcn@4.22.1 add @ai-elements/conversation @ai-elements/message @ai-elements/prompt-input @ai-elements/chain-of-thought @prompt-kit/system-message --yes --overwrite
```

Existing Button/Input were unchanged. Unrelated changes to Separator/Tooltip
client directives were restored. The registered Nova style generated the needed
shared primitives (including input-group, textarea, collapsible and menus).

The selected Message/MessageContent and Conversation/ConversationContent source
is retained; unused rich response, branch, download, scroll-button and message
action helpers are omitted from these modules. The product continues to
render committed text and Find marks as text, so unused Streamdown/CJK/code/math/
Mermaid packages were removed. AI SDK 7.0.148 is imported as types only; this adds
no renderer model calls, Agent runtime, provider configuration or persistence.
Other required direct pins: use-stick-to-bottom 1.1.6, nanoid 6.0.2, cmdk 1.1.1 and
Radix controllable-state 1.3.0 (the version already used by installed Radix).

New copied components use relative local imports and explicit React namespace
imports where needed by the repository's existing Node-rendered component tests.
Their component structure and primitives remain intact. PromptInputTextarea's
IME guard includes keyCode 229. Its text-paste handler is deliberately left native
at the call site; the product has no attachment backend. No attachment, stop,
model menu, response action row or invented capability is rendered.

Conversation retains the library's scroller/content structure. The existing
accessible scroll region is applied through its public context reference. The
public target callback preserves the current offset, while the established
Find/follow/selection controller remains the single reading owner. Token-based
CSS removes default user bubbles and keeps the same reading size for both roles.
The prompt keeps one opaque boundary and one keyboard focus outline, including
when its Send button is disabled. Existing raw text, public bindings and controls
stay visible; library trace/status components add no transport or authority.

## Actual validation

Product/test commit: `6d35d9462e9e3c359877807b40525aa329192661`, based on merged T-8
`0c81fb64c61b9bb7caa44b24910eb0a26218885a`.

| Check | Actual result |
| --- | --- |
| Frozen preparation, docs, complete typecheck | Passed in Docker, Node 22.22.3 / pnpm 10.6.0 |
| Core/integration tests | 1,029 passed |
| Script tests | 31 passed, one existing Linux platform skip |
| Smoke, build and bundle-check | Passed |
| Focused strengthened native capture test | 1/1 actual Electron passed |
| COMPLETE isolated Electron | 245/245 passed across four shards, zero retries/skips |
| Frozen renderer production graph | 105 external package names, zero duplicate versions |
| Initial independent source review | No source correctness issue; trace screenshot finding corrected below |

The initial candidate also passed its 11-case Find/workspace/component focus and
complete 245-case suite. Independent review confirmed the library scroller/public
API integration, controlled draft behavior, plain text and exact Activity truth.
It found that the trace capture retained an earlier reading offset and did not
actually show its tool row. The test now preserves its reading-restoration checks,
then deliberately clicks Latest messages and requires the completed tool row and
Activity status to be fully in the viewport before capture. The stronger test and
the entire final-head suite pass; no production change or weakened assertion was
used to resolve the evidence finding.

Actual source-bound evidence is owner-local at
`/Users/yem/.local/share/wivyn-loop/state/manual-t9-evidence.json`.
It retains exact source and upstream registry hashes, frozen production versions,
full/focused results, PNG paths/hashes and artifact roots:

- `/Users/yem/.local/share/wivyn-loop/snapshots/manual-t9-6d35d9462e9e3c359877807b40525aa329192661/e2e-artifacts/run-SVf8xT`
- `/Users/yem/.local/share/wivyn-loop/snapshots/manual-t9-6d35d9462e9e3c359877807b40525aa329192661/e2e-artifacts/run-lgRoW2`
- `/Users/yem/.local/share/wivyn-loop/snapshots/manual-t9-6d35d9462e9e3c359877807b40525aa329192661/e2e-artifacts/run-SlzFRO`
- `/Users/yem/.local/share/wivyn-loop/snapshots/manual-t9-6d35d9462e9e3c359877807b40525aa329192661/e2e-artifacts/run-B7Kb9y`

| Actual Electron screenshot | SHA-256 |
| --- | --- |
| conversation-components-760x560.png | `d1bb084bbe17c15d49749131da505d64e6bbd250fe7269cff43ac5833bcb13c9` |
| conversation-components-900x700.png | `1f3e97c5bc663641e9b454a94c9015feb21692e74c7c3f7e00b7d4c4ce12b2dc` |
| conversation-components-real-tool-trace.png | `44eead46ba70ed528baa8e1290c7c42296a14e22ab459eaa193f58d59722d1b4` |

Captures contain synthetic fixture data in the actual Electron client area.
Window sizes are 900×700 and 760×560; the native titlebar is outside the image.
The two reading images deliberately preserve a scrolled long answer and an unsent
draft. The trace image follows explicit Latest navigation and shows the genuine
completed read_text_file row and Activity status; snapshot and Activity polling
remain independent, so an admission may still await its next saved-history poll.
All text stays inert, role typography is shared, bubbles are absent, and one opaque
composer boundary/focus outline remains. This is presentation evidence, not a new
runtime or performance claim.

Documentation-only delivery commits inherit this exact complete Electron result
under the existing policy and rerun ordinary frozen/offline gates. Final SHA/diff
binding is recorded separately in `state/manual-t9-delivery.json`; final fresh
independent acceptance review examines that record and these actual images.
Native macOS IME/screen-reader/tray, Windows and packaging remain unverified.
