# Desktop UI/UX redesign baseline

> **Partly outdated.** [ADR-0019](../DECISIONS/0019-native-core.md) moves the desktop to a native macOS app. The 藤雾 tokens and the shell direction carry over, now in light and dark (see [Tokens](#tokens)); the web component stack and the banned-library list went with the Electron renderer (WIVYN-90).

Status: **owner-selected reference (2026-10-21); foundation, T-8 shell, T-9 conversation and T-10 confirmations and T-11 work rows implemented and validated. T-12 feature surfaces implemented and validated; T-13 pin sorting and canonical styles implemented and validated; T-14 mounted-feature coverage implemented and validated; final independent acceptance remains a merge gate.** It supersedes the temporary MonoCode-inspired shell described in DESIGN-PREVIEW.

## Native layout rules (current)

顶栏由内容区自绘，窗口采用隐藏标题栏样式，保留系统红黄绿。不得创建空的原生工具栏项目来撑高度，也不借原生工具栏排布业务控件。侧栏开关对系统窗口按钮做**自适应避让**：普通窗口测量红黄绿在顶栏内实际占用的边界，之后加语义间距；全屏时红黄绿退出自绘顶栏，开关收至正常左边距，临时呼出系统菜单栏不会推挤自绘控件。进出全屏时，系统切换过程中保持开关原位，窗口完成切换后再通过统一 Motion 的 0.36 秒缓入缓出平滑移动，避免动画提前在系统过渡画面中结束。首次布局直接落位，遵循系统减少动态效果设置。顶栏高度取红黄绿实测垂直中线的两倍，所以红黄绿、侧栏开关和标题落在同一条中线上；全屏时红黄绿退出，顶栏保持原高度。标题对整个顶栏居中，两侧各让出开关占用的宽度，不随开关的避让位移漂移。

会话标题是一枚漆面梭形（`ConversationTitle.swift`、`TitleMist.metal`）：中段平直留给文字，两端像笔锋收笔一样先饱满、再内收成细尖，上沿比下沿收得早，所以尖端微微上挑；静止时左尖略高、右尖略低，整体带一点流势。字与花下那句 “Wivyn — grows with you” 同一口气：拉丁字母用 New York 意大利斜体，中文没有斜体，用在中文排版里担当斜体角色的楷体，并略放大 5% 与拉丁字母齐平（`Typeface.title`，12.5pt）。紫藤墨雾封在两个尖端里，由 Metal shader 实时计算（扭曲的分形噪声），内缘被噪声撕成丝缕，尖端各有一点微弱的闪光，外侧透出很淡的光晕；描边两端深、中间淡。思考时墨雾缓慢卷动，两个尖端错拍地轻轻伸缩、上下摆动；生成回复时一缕雾沿边框内侧从左向右流，边框上有一道光随之走过，右尖往前探；结束后雾和尖端缓缓收回并静止；失败时墨雾褪成灰色。所有变化都是慢速缓动，没有回弹。雾有自己的时钟，只在动时走，停下是缓缓减速，恢复时不会跳。静止后停止逐帧绘制；减弱动态效果或窗口在后台时直接显示各状态的静止画面。记忆、设置页只有纯文字标题；空标题不显示。注意：app 自带的 `-snapshot` 抓不到 Metal 效果，检查标题要用真实截屏。

**以后的设计禁止用定死的坐标或补偿距离定位。** 不得使用固定窗口坐标、猜测的避让偏移（例如原来的 `86pt`），或减去假定控件宽度的补偿公式。必须依赖布局关系、安全区、内容固有尺寸或真实几何测量来适应窗口、系统控件和内容变化。控件尺寸、语义间距、圆角和栏宽等设计 token 可以固定，但不能充当坐标补丁。

## Scope

- **Chinese UI.** Every label, button, status, placeholder and message is Simplified Chinese (owner decision, 2026-10-23). Keep technical terms as they are: Wivyn, Agent, MCP, Skill, Web, Token, model names and file paths, and plain module names.
- **Light and dark themes.** The native app uses its theme tokens and supports following the system.
- **Native macOS only.** SwiftUI/AppKit own the desktop window and controls (ADR-0019).
- **Native components and tokens.** Build app components from system controls with shared tokens; visual history below is not a runtime dependency or persona.

## Historical Electron references (superseded by ADR-0019)

**Function first.** The demo predates much of the implemented product, and its screens and flows differ from what the app actually does. The implemented features decide **what** each screen contains and how it behaves: its structure, navigation, flows, states and copy. The demo only guides **how it looks**: type, density, spacing and component shapes. Colour comes from the [tokens](#tokens) below, not from the demo, which is still dark. When they differ, follow the implemented feature and give it the demo's look. Never drop, hide, reorder or reshape a working feature to match the demo, and never add a demo element the product doesn't back.

[`wisteria-elements.html`](wisteria-elements.html) is a **visual reference**, not a pixel spec. It is one self-contained HTML demo with a Conversation view and a Components sheet; open it in a browser, it loads nothing remote. It shows the intended density and component states; its dark colours are superseded by the tokens. Its sample content (Kyoto trip, calendar, model names, routines) is illustration only. Never ship a fictitious panel, control or number that the Engine does not back.

1. Compose every screen from the libraries in the stack below. Install components through the shadcn CLI and its registries, so their source lives in the repo and stays editable.
2. Keep a library component's structure, behaviour and accessibility. Make it look like the demo through theme tokens and Tailwind classes, not by rewriting it.
3. When the demo and a library component disagree, the library component wins. Match the demo's look as closely as tokens allow.
4. Hand-write a component only when no listed library has one that fits. Say why in the Linear issue.
5. Never add a second library for a job that the stack already covers.

## Stack (one library per job)

| Job | Library | Used for |
| --- | --- | --- |
| Base components | [shadcn/ui](https://ui.shadcn.com), Nova style | Buttons, inputs, menus, dialogs, popovers, tooltips, switches, scroll areas, sidebar |
| Agent components | [AI Elements](https://ai-sdk.dev/elements) (shadcn registry) | Message, Conversation, Reasoning, Chain of Thought, Tool, Task, Plan, Queue, Confirmation, Checkpoint, Context, Prompt Input, Suggestion, Inline citation |
| Agent components | [prompt-kit](https://www.prompt-kit.com) (shadcn registry) | Text shimmer, Thinking bar, System message, Scroll button, Source |
| Composer and effects | [Cult UI](https://www.cult-ui.com) (shadcn registry) | Prompt composer patterns: staggered placeholder, send ↔ stop crossfade |
| Effects catalogue | [libraries.dev](https://libraries.dev) | Thinking orb and border beam, only through a listed library or copied component source |
| Styling | Tailwind CSS v4 | The tokens below as CSS variables in one theme file |
| Icons | Lucide (`lucide-react`) | Every icon; no other icon set |
| Motion | Motion (`motion`) | `MotionConfig reducedMotion="user"`; animate opacity and transform only |
| Layout | `react-resizable-panels` | The sidebar / main split |
| Drag and drop | `dnd-kit` | Conversation pin reordering |
| Client state | Zustand | UI state only; Engine data stays in the existing hooks and IPC |
| Toasts | Sonner | Drop its `next-themes` peer; there is one theme |
| Markdown and code | Streamdown, shiki, pele | Wivyn's answers as Markdown; code and file views highlighted by shiki's JavaScript engine with a CSS-variables theme from the tokens (granted 2026-10-23); ```mermaid blocks rendered as themed inline SVG by pele with links and images off (granted 2026-10-28, WIVYN-55) |

`apps/pergola` enforces this table through `apps/pergola/stack.json`; see [ADR-0011](../DECISIONS/0011-frontend-v2.md).

Dependency rules:

- Pin exact versions.
- Run `pnpm list --prod` after every addition and check for duplicate versions.
- Registry components may pull their own dependencies. Check each one against the table first, and keep only what is needed.
- Every new dependency needs the owner's `deps` grant on that task.

## What the demo shows

These are visual patterns to reuse where an implemented feature needs them, not a feature list.

- **Layout (WIVYN-47, owner design, 2026-10-25):** the sidebar, 40px top strip, and 28px bottom strip form one continuous canvas. The main work page has 12px corners, an 8px right inset, and an 8px left inset when navigation is collapsed. The sidebar is 240px wide. Reading and input columns are at most 720px. Empty conversations center the existing composer above the vertical midpoint; messages or pending submissions dock it at the bottom without replacing the textarea. There is no top tab bar.
- **Navigation:** there are no feature rows yet; Vine pages will add them (WIVYN-79). Small header buttons retain ordinary and project conversation creation. Pinned, project, and 日常 groups use saved conversations. Wivyn's dropdown stays inside the sidebar and contains Settings. Open conversations are tabs in the title strip, and a tab's tooltip shows project metadata; the composer owns project selection and removal. Archives live in Settings.
- **Settings mode:** the sidebar changes to 返回 Wivyn and vertical 模型, Vines, Graft, 归档, and 关于 navigation. The main page changes with the category while the outer strips remain stable. Returning restores the working page, draft, and reading position. Settings forms stay mounted, hidden sections leave the focus and accessibility trees, and leaving a probe's page invalidates its result.
- **Density and motion:** navigation uses 13px text with 20px line height and 28px rows. Auxiliary labels use 12px with 18px line height. Reading text stays 15px with 1.75 line height. Page and composer corners are 12px, ordinary controls 8px, navigation and menus 6px, and compact notices 4px. Sidebar transitions take 220ms, can reverse from the current position, do not scale text, and stop for reduced motion. These are Wivyn targets, not measurements of Linear's DOM.
- **Agent work as a trace:** every step is one line: an icon, a title in the right tense, a quiet description and an expandable body. Reasoning, Chain of thought, Subagent, Plan and Queue reuse that row.
- **Confirmation:** one card shape for every restricted action. It has a source chip, a title and summary, an inset list of effects (`+` add, `~` change, `−` remove), and a footer with the answers.
- **Lists that open in place:** one row component, opening in place. Unread is a pale dot, never an edge line.
- **Composer:** attachments as chips, the model menu, a Context indicator and send ↔ stop.

## Tokens

**These tokens fix the colour palette.** The owner chose **藤雾 (Wisteria Mist)** on 2026-10-23 from three prototypes, for the feeling of purple, noble, calm and longing (思念). WIVYN-95 (2026-11-09) refined it into light and dark themes, warmer and more even. The source of truth is [`apps/macos/Wivyn/Theme.swift`](../../apps/macos/Wivyn/Theme.swift); the owner picks follow the system, light or dark in Settings → 外观.

How the scale is built:

- **OKLCH**, so equal steps in lightness look equal (the reason Linear and Evil Martians generate themes in LCH/OKLCH), with **Radix's step roles**: grounds, interactive fills, hairlines, text. Each token has one job.
- **Both themes stay in the wisteria hues (288–302).** Round 2 tried a warm lilac (hue 325) and a colourless dark; the owner found the first pink and the second an ordinary dark theme with no purple and no character.
  - **Light, 藤雾**: a violet mist, never white. Grounds sit at L 0.93–0.98, softened by lightness rather than by warming the hue, with violet-black ink.
  - **Dark, 漆夜 (lacquer night)**: noble through restraint. A flat ink-violet near-black, like lacquer, with just enough chroma (≈0.024) to read as violet; the words in warm ivory, everything secondary in violet-grey; wisteria muted and kept to a few small marks. No glow or gradient: round 3's saturated indigo ground, lavender text, bright accent and moonlight glow read as cheap, generic "AI" dark mode.
- The app's accent colour (`Assets.xcassets/AccentColor`) is a pale wisteria, so text selection is a light lilac rather than a heavy purple. Controls that need the full accent take `Palette.wisteria` explicitly.
- Every reading pair is at least 4.5:1. `ink-4`, used only for timestamps and placeholders, is at least 3.4:1.

| Token | Light | Dark | Role |
| --- | --- | --- | --- |
| canvas | `#E9E5F0` | `#0A0711` | Window, title strip and sidebar |
| paper | `#F3F1F8` | `#110E19` | The page |
| surface | `#F8F6FC` | `#191522` | Raised: the composer, popovers |
| well / hover / select | `#EEEBF5` `#EBE7F4` `#E1DCF2` | `#15111E` `#1C1725` `#241E31` | Inset area / hover fill / selected row |
| line-soft / line / line-2 | `#EAE6F1` `#DFD9E9` `#D1CADF` | `#181520` `#24202E` `#332E3F` | Dividers / card borders / control borders |
| ink | `#282238` | `#A3A2AA` | Primary UI titles and focused controls |
| ink-body | `#2B253B` | `#93909A` | Conversation reading & input: `ProseView` (body, headings, bold, math), `OwnerBubble`, `ComposerInput` |
| ink-2 / ink-3 / ink-4 | `#524B62` `#6C657A` `#7F788B` | `#817E8A` `#76717F` `#6A6674` | Secondary / labels / timestamps and placeholders |
| wisteria (hover, pressed) | `#6852AD` (`#5B459C`, `#503C8A`) | `#9687C4` (`#A597D1`, `#8778B3`) | The one primary action per view, live work, the spinner |
| wisteria-soft / wisteria-ink | `#E4DFF8` / `#533F8D` | `#1F1A2B` / `#958CB4` | The owner's words, highlights / accent text, links |
| petal | `#A08FD0` | `#9083B5` | Focus ring, reasoning marks |
| fog / moss / rose | `#686F92` `#416F52` `#B0455C` | `#8F96B7` `#75A58B` `#CC7C89` | Waiting / done / failed |
| rose-soft / rose-ink | `#FAE3E6` / `#8E3649` | `#391D23` / `#D2979F` | Error fill / error text |

Radii are 6 (inline code, navigation), 10 (controls), 12 (rows, the page), 16 (cards) and 24 (the composer). Durations are .12s for feedback, .24s for opening and switching and .36s for entrances, eased `cubic-bezier(.22,1,.36,1)`; loops ease in and out. Two shadows: card `0 10px 30px rgb(60 40 120 / .07)` and pop `0 20px 50px rgb(60 40 120 / .14)`. Lucide icons get an animate-ui-style hover motion (`animate-icon-*`), off under reduced motion. Fonts stay system fonts: Songti SC for the wordmark, SF Mono for code and the dango.

Map these onto the shadcn theme variables (`--background`, `--card`, `--primary`, `--muted`, `--border`, `--ring`, `--destructive` and so on) instead of inventing a parallel set. Type is small, after Linear (WIVYN-95): the agent and the user share one reading size, 14pt with about 1.75 leading and 0.12pt tracking; the chrome (sidebar, title) is 12.5, labels 11.5, timestamps 11, the empty-state greeting 17. The reading column is 560pt, about 40 Chinese characters a line. System fonts (SF with PingFang SC). The source of truth is `Metrics` in `Theme.swift`. The agent and the user are told apart by colour only.

### A reply's words

A reply is Markdown set by TextKit 2 in one text view (`apps/macos/Wivyn/Prose.swift`; the sizes live in its `Typesetter`), so a selection runs across paragraphs, lists, code and tables and copies as written.

- **Lines** keep their natural 17pt fragments plus 7.5pt of leading (24.5pt step), so inline code or a symbol never pushes a line down. Paragraphs are 20pt apart, list items 14–15pt, and code, tables and rules take 20pt.
- **Headings barely grow** (the owner dislikes enlarged headings in replies): level 1 is 16.5pt, level 2 is 15pt, level 3 and below are 14.25pt; all are semibold and are set apart by the space above them (30 / 26 / 22pt).
- **Inline code** is SF Mono a step smaller on a rounded `hover` ground. **Links** are `wisteria-ink` with a faint `petal` underline. Strong text is semibold, never a colour.
- **Lists** hang: markers are `ink-3` and end at one right edge, so "9." and "10." line up. **Quotes** are `ink-2` beside a 2pt `line-2` bar that runs unbroken through the quote.
- **Code blocks** sit on `well` with a hairline, 12.5pt SF Mono; long lines scroll sideways and never wrap. The corner names the language and becomes 复制 under the pointer. The highlight is three quiet colours: keywords `wisteria-ink`, strings `moss`, numbers `fog`, comments `ink-4`. Selected code uses `codeSelect`, a step deeper than `select`, so it reads clearly on `well`.
- **Tables** have hairlines under their rows and nothing else: no box, no column rules. The header is a label (`ink-3`, medium). Column widths are measured from the cell text, prose-heavy columns absorb wrapping pressure first while short columns stay whole, and a table only scrolls sideways when even its minimum widths exceed the column. Inline `<br>` in paragraphs and table cells becomes a real line break.
- **Trace rows** open newest first under the header, so the pile's tiles fan out into the rows they represent; expansion and step output animate their clipped height frame by frame with a critically damped spring instead of snapping the transcript.
- **Arriving text** is let out at an even pace about a quarter second behind the model, and each new word comes in from clear to ink over 0.3s. Emphasis, code and links that are still open are closed while the text arrives, so their symbols never flash. Under reduced motion the text appears at once.

### Motion

Every animation takes one of the steps in `apps/macos/Wivyn/Motion.swift`; the controls built on them are in `Controls.swift`. The owner chose these on the sample page (`-page settings -section motion`), which shows each control in each state and can slow them down.

- **Four steps.** Feedback (hover, press, focus): in over 80ms, out over 160ms. Settling and revealing are springs without bounce (0.2–0.38s). Leaving is a 120ms fade; a page's own words enter over 360ms. Loops (the spinner, the bud, the shimmer, the wisteria, the sidebar's 藤序) are outside these. Under Reduce Motion the springs are off and the fades stay.
- **Things come into focus, they do not slide in** (`Mist`): out of focus and a little small, then sharp, as a symbol is replaced. A form over a page, a floating panel, a step's output, a line that replaces another and the tick of a checked field all arrive this way. Behind a form the page steps back (0.985) and blurs.
- **Sidebar work is 藤序** (`SidebarWorkIndicator`, `SidebarWorkGeometry`): a W curls into the wisteria icon, opens its petals at offset times, unthreads into a long bow and settles back to W in a 10.8-second loop. Native filled outlines preserve tapered ends and fine pointed petals, with a reinforced hairline in the fixed 24 × 28 pt frame. Quintic timing joins each pose with continuous position, velocity and acceleration. A silver highlight with a violet tail follows each pressure outline by arc length, with a 0.7 pt halo and delayed passes through the petals. Its two passes per loop fade at the strand ends. A shared clock keeps the now line and conversation rows in phase; only their canvases redraw. The clock rests while the window is inactive or the sidebar is hidden, then resumes its previous phase. Reduce Motion holds a still W without the traveling light. Ended unseen fades to a still `O` without a bounce.
- **Agent work is 凝星 V · 浮游** (`AgentParticleGeometry`, `AgentWorkIndicator`, `AgentWorkClock`): 820 grains retain their identities through five volumes, 凝星、回澜、双汐、绽尘、悬星, on an independent 18.8-second loop. Staggered quintic transitions gather and scatter the layers; a silver sweep and local circular glints give depth without joining the particles into lines. The optical drawing is 24pt, centred in the header's existing 18pt slot in both collapsed and expanded traces. A new live reasoning or tool step adds a layered pulse. An expanded trace keeps the mark and carries a fine flow to the measured active row (`TraceActivity`); the actual tool symbol catches a reflection. Light uses deeper violet and dark uses violet and silver. A trace's own clock pauses while hidden, inactive or ended and resumes its previous phase; Reduce Motion holds a still field without traveling light. It runs independently of the sidebar clock.
- **The selection stretches** (`SlipTrack`): the slip of paper behind the selected row or segment does not travel as a piece. The edge ahead arrives first (0.2s), the other follows (0.38s), and it never bounces. Too far to stretch across (six times its own length), it fades out here and in there. The sidebar, settings, memory, a `Choice` and the `Switch` all move this way.
- **Hover is wisteria mist** (`Haze`), not a grey fill: a 7% veil over the control and a denser pool under the pointer that follows it, as the light on the wisteria plate does. Pressed, the veil thickens. In a list it arrives at once and fades as the pointer leaves. Quiet buttons and keys take `wisteria-ink` while hovered.
- **Buttons give when pressed**: 0.97, a small key 0.94, and spring back with the one small bounce in the app (0.15). A primary button stands off the page on a shadow, rises under the pointer and lies flat when pressed.
- **The switch** is a slip in a well, a choice of two shrunk down: on, the well fills with wisteria and the mark on the slip turns from ○ to |. Held, the slip leans toward where it is going.
- **A field** grows a halo out of its ring when it takes the caret; its prompt steps aside, and drifts off as the first letter is typed. Found wrong, it turns `rose` and shakes its head once.
- **The seal** is one block of ink in two sizes: sending, it draws in to the small stop square, a ring spreads from its frame, and a stroke of light walks the frame while Wivyn works; when the turn ends the ink floods back and the arrow comes out of the mist.
- Not built: a focus ring that follows the keyboard onto buttons (the switch has one); the specimens show how it is to look.

### Agent work

Wivyn's work between two messages never floods the column (`TraceView.swift`, `Cards.swift`; the reading of a tool call is `WivynKit/Trace.swift`).

- **A run is one line, in English.** The owner asked for the words of a run (verbs, counts, states) in English: they sit among paths and commands. While it works the line says what is being done now ("Running pnpm test", with `step 4`) and changes in place, each line coming out of the mist as the last leaves; settled, it says what was done ("Read 2 files, edited 1 file, ran 2 commands"), counting only steps that finished, with `1 failed` or `1 interrupted` beside it. This replaces the earlier one-row-per-step trace.
- **The last steps are a pile of tiles** at the head of the closed line, one 18pt tile a step with the step's symbol (a `rose` mark for one that failed); they gather there as the run works. Opened, the pile comes apart and each tile goes to the head of its own row, and the run becomes a shallow `well` with a hairline.
- **The steps are behind it**, 28pt rows that come into focus one after another: tile, verb, target in SF Mono, and a count at the end (`610 lines`, `+2 −1`, `3 matches`, `exit 1`). A row with output opens onto it, on `paper` inside the run's well: a terminal (its last 12 lines), a numbered diff with signs and a faint tint, search hits by file, a file with line numbers, web results. Long output shows "7 more lines" instead of scrolling inside the scroll.
- **A call that lost its result is `interrupted`**: the particle mark appears only for live reasoning or a running tool. Waiting questions, interrupted calls and completed runs keep their own still symbols.
- **Live text shimmers**: a band of light crosses the line that says what is being done, using the trace's clock alongside its particles. Off under reduced motion.
- **A question (`ask_owner`) and a plan (`plan_ready`) are not cards.** Their words stand on the page like any of Wivyn's; only the choices are a raised list on `surface`, rows parted by hairlines (options numbered, ⌘1–4; a plan's steps, then 开始执行 ⌘↩). The owner's own words go in the composer, whose placeholder says so; there is no second text field. A waiting question is marked by a `fog` dot that breathes. Answered or started, it folds to one line.
- **The task list rides on the composer's top edge**, inside the same sheet: a ring, the step under way and `2/4`; the list on a click. It hides while a plan waits, which lists the same steps.
- **A failed turn** is a line, not a banner: a `rose` mark, the words in `ink-2`, and 重试 as accent text. It says only what the core knows (the provider failed). **A stopped turn** keeps what was written and ends with "你停下了这一轮".
- An output lies on `paper` with a hairline inside the run's `well`; nothing is nested deeper than that.
- Answering, starting a plan and retrying are not wired to the core yet.

### The composer

Built like an instrument, not a chat box (`Composer.swift`, `ComposerInput.swift`, `ComposerPanels.swift`): a tray holds a raised writing sheet, and the tray's lip under the sheet is a rail of settings. The first version, one sheet with a row of grey chips, was rejected by the owner as plain and without design; so was the "letter paper" idea behind it, which round 1 had already turned down.

- **The tray** is `well` with 18pt corners and a hairline, 14pt wider than the reading column on each side. Wivyn's task list rides on its upper lip.
- **The sheet** is `surface` with 14pt corners, inset 4pt in the tray, with a faint shadow; its edge turns `petal` with the keyboard. It holds only what belongs to this message: the attachments, the words, and two 28pt square keys, `+` to attach and the seal to send. One line of text sits between the keys; text that needs more takes the sheet's full width and the keys move to a row of their own under it, so no empty column is left beside a long draft. It grows to ten lines and then scrolls; a new conversation opens on three.
- **The rail** (32pt) holds what the message is said into, in two groups parted by hairlines: on the left the project (folder, name, branch) and the context gauge; on the right the model and the thinking level. Controls have no ground until the pointer is on them, and then `select`, since the plain hover fill does not show on `well`.
- **A model goes by its maker's own mark** (`Assets.xcassets/Models`, from lobe-icons, MIT), on the rail and in the model panel, in the maker's colour where it has one and in `ink` where the mark is a single colour. The model's name decides before the provider, so Qwen served by Ollama is still Qwen; a maker without a mark gets its initial. In the model panel (`[288, 368]` pt), `namespace/model` labels dim the prefix, stack extra-long namespaces under the model stem, middle-elide rather than cutting the distinguishing tail, and pin 管理模型… beneath a full-width hairline.
- **Thinking is in English** (Off, Low, Medium, High, Max; the owner found the Chinese words odd here). On the rail it is four rising bars lit up to the level, and a fixed-width compact word (`Off` to `Max`, with `Med` on the rail so switching levels never shifts adjacent controls). Its panel is a five-stop recessed track backed by `SlipTrack`, with a hollow ring on `Off`, rising bar cadences on `Low`–`Max`, constant-weight labels, a quiet Chinese hint in the header, and hysteresis when scrubbing across stops. The first try, a hairline with dots on the rail, was rejected as monotonous; the earlier snapped wedge slider chattered on stop borders.
- **Context is an open arc**, never a ring (the ring is the task list's), with the percentage. `ink-3` while there is room, `fog` once old turns are about to be folded into a summary, `rose` when the window is nearly full; its panel shows the count, a bar with the folding mark, and one sentence.
- **The seal** is a rounded square: `wisteria` with an arrow when there is something to send, `well` when not, a `wisteria-soft` stop square while Wivyn works.
- **Attachments** share one height (48pt): an image as itself, a file as an icon on `wisteria-soft` with its name and size. A remove mark shows under the pointer. A drop anywhere on the tray lands there, and the tray says so with a dashed `petal` edge.
- **Keys**: Return sends, Shift+Return is a new line, and Return never sends while an input method composes. Mentions and the leading command are `wisteria-ink`.
- **Suggestions** float above the tray at its width: `@` lists the project's files (name, then folder), `/` as the first word lists Skills. ↑↓ move, Return or Tab takes one, Escape puts them away.
- **Panels** are drawn by the app (`surface`, hairline, the pop shadow), stand 8pt above what opened them and close on a press outside or Escape; no system popovers. In a list the `select` highlight follows the pointer, as in a menu, and the current choice is told by a tick. A text view lying under a panel does not show its I-beam through it (`PanelCover`). Icons are SF Symbols outlines at one weight.

### The mind page

Her mind, looked at by the owner (WIVYN-172; `MindPage.swift`, `MindThread.swift`, `MindMemory.swift`, `MindPrune.swift`, state in `MindStore.swift`, words in `MindWords.swift`). It opens from 心智 at the foot of the sidebar (⇧⌘M) and has three facets in a `Choice` (⌘1–3). 记忆 is live (WIVYN-173), and so are 脉络, 修枝 and the state line (WIVYN-174), her explorations and the entries elsewhere (WIVYN-175). The sample states are `-page mind -mind empty|first|long|events|sleeping|exploring -facet thread|memory|prune`.

- **No figures on the page.** No counts, scores, bars, gauges or clock times, and no graph of nodes. Days are named as one says them (今天, 前天, 星期二, 十一月九日) and times by the part of the day (凌晨, 夜里). Token budgets are numbers, so they live in 设置 · 通用 and the page only points there.
- **Her own words speak in the italic voice** (`Typeface.voice`): Kaiti for the Chinese, New York italic for the Latin, set run by run so full-width punctuation keeps one em. Labels, dates and the owner's controls stay in the sans.
- **State line**, top right: 醒着 with when she last slept, a breathing moon while she sleeps, the bud while she explores (with 去看看). Tampering or an escape adds a `rose` 有异样 that leads to 修枝.
- **脉络** is a hairline vine of days, newest first, seven at a time. Each day is a knot (bright a wisteria bead, even an ink dot, low a hollow fog ring) with her lines beside it; runs of empty days fold into 这几天很安静. Below: the concerns she still carries (when she means to raise each, its horizon, and 已释怀), her portrait and 我们之间, the dispositions grouped by kind, and her own explorations.
- **记忆** is a list (search, kind filter, ↑↓, ⌘F) beside the node. The node's title is in Songti; under it an obi band in `wisteria-soft` says when she recalls it. Links and evidence follow; following a link leaves a one-step 回到「…」. Revising is a form; forgetting asks once, with 先不了 as the default and the danger button (`rose`) for 遗忘.
- **修枝** is the journal by day: one row per changeset, a whole night of sleep folded into 睡了一觉. A row opens into a `well` like a trace: the operations grouped by phase, rejected operations with their reasons in `rose`, and a revert; what a revert could not take back is listed under it. Visibility events stand at their time; tampering and escape are `rose`.
- **Entries elsewhere.** The new-conversation page shows the line she woke up with in place of its subtitle, coming into focus after the greeting. The rewind sheet has a switch, off by default, to erase what the undone turns left in her mind; the line under it says which way it goes. An exploration opens as its conversation from 脉络 or 修枝, never from the sidebar; its title bar names it.

## Banned (墨紫 rules, kept by the owner)

- Gold, amber or "lamp" warmth in any form.
- Photos, illustrations, textures, noise overlays and decorative backdrops, except the owner-approved WIVYN-48 brand pair (the 小藤团子 mascot and the ASCII wisteria backdrop).
- Glow: blurred halos, radial light, rim glow and pulsing shadows. A border beam, if used, is a thin 1px line with no halo.
- Glass: `backdrop-filter` blur. Surfaces are opaque.
- Pills (fully rounded buttons) and coloured left-edge stripes. (Chat bubbles were lifted by the owner on 2026-10-23 for the transcript. Since WIVYN-48 only the owner's message is a bubble, on the right in wisteria-soft; Wivyn's words are plain text led by the dango.)
- Message action rows and feedback widgets (copy, thumbs, regenerate under every message).

## Preserved behaviour

The redesign changes presentation, not truth. Everything listed under "Preserved interaction and truth" in DESIGN-PREVIEW still holds: the IME/composition guard, pending/failed semantics, scroll anchoring, local storage and provider disclosure. The desktop smoke suite runs through `pnpm e2e:isolated`; give controls stable accessible roles and names so its journeys can find them.

## History

The earlier exploration log (photos, palettes, voided 墨紫 sign-off) stays outside the repository. It is not part of this baseline.

## Frontend v2 (2026-10)

The previous renderer and its T-7…T-14 application log were deleted on 2026-10-23; they remain in git history before [ADR-0011](../DECISIONS/0011-frontend-v2.md). The rewrite in `apps/pergola` follows this baseline and the rules in its README. Its feature list comes from the product component tree. The v2 component plan is in components-v2.
