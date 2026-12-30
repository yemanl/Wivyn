# Wivyn 如何把委托做完

这份开发计划供后续 Core 开发者接手。**从 Phase 1 开始，先交付能复现问题的测试和评测基线。** 如果仓库已有后续实现，先按各阶段的验收条件核对缺口。每次只做当前约定的阶段。

产品方向与混合复核策略已经讨论过。下文的类型、触发条件和实现顺序是设计建议。现有行为以源码和测试为准，已接受的架构约束见 [AGENTS.md](AGENTS.md) 和 [决策索引](docs/DECISIONS/README.md)。

## 给下一次开发会话的起始指令

> 先读 [Phase 1 结果](evals/harness/phase1-findings.md)。检查哪些委托在自然停止时仍有可行步骤，哪些在用户只说「继续」后取得了进展。先复现具体缺口，再决定干预方式。保留离线控制流测试和简单冒烟测试。不要因短任务全部通过就开启生产续跑。

## 先理解产品

Wivyn 是长期陪伴一个人的 Personal Agent。用户希望她有接近 Codex 的工程能力，也能处理生活事务、做研究、聊天，并在空闲时发展自己的兴趣。当前的首要问题是偶尔需要人催她继续，让人不敢放心托付。

衡量改进时，问两个问题。她是否把明确交给她的事情做到了约定的程度？当用户只想讨论、主动叫停或改变主意时，她是否恰好停在正确的位置？

- 聊天和讨论保持自然。用户说“先研究方案”，给出有证据的建议就可以结束。实施建议超出这次范围。
- 明确委托优先由主模型判断。Core 提供它可能遗漏的事实。复杂或结论存疑的任务才考虑独立复核。
- 用户的要求、她自己的计划和她自主产生的兴趣分开记录。内在活动可以提出问题，也可以决定暂时搁置。不能把自主探索写成用户要求。
- 保持中性的初始身份。工程可靠性不依赖预设性格。尊重 [产品定义](docs/PRODUCT.md) 和 [Mind 的证据规则](docs/architecture/mind.md)。

## Phase 0 已完成的基础

基准提交是 [807f3ce4](https://github.com/yemanl/Wivyn/commit/807f3ce47560a1e98f53279a6937b751eb97d25d)。该版将 Pi Durable、Pi AI 和 Chord 从 1.4.0 一起升级到 1.11.0。TypeBox 1.3.27 改为直接依赖以保留工具参数定义。该提交没有接入完成复核。

当时全量套件通过 452 项。另用 1.4.0 生成的临时数据验证了模型调用中断、等待回答、强退、排队、重复提交和长历史迁移。跨版本实验用的是合成数据，临时脚本和数据库不在仓库中。仓库内的 [强退测试](apps/core/src/testing/generation-recovery.test.ts) 验证同一版本重启后复用已提交工具结果。它不保证发生在提交前的外部副作用只执行一次。

保持紧跟 Pi 上游。每次开工核对 [Core 依赖](apps/core/package.json) 和上游稳定版，发现新版时把升级与行为实验分开提交。精确锁定匹配版本，使用公开 API，按 [升级验证](docs/guides/verification.md#pi-durable-upgrades) 重测。不要让旧 Core 打开迁移后的数据，见 [回滚说明](docs/architecture/storage.md#upgrading-pi-durable)。

```sh
git status -sb
git log -1 --oneline
git worktree list
pnpm --filter @wivyn/core list --depth 0
npm view @earendil-works/pi-durable version
```

先读 [系统图](docs/ARCHITECTURE.md)、[Core 指南](apps/core/README.md)、[会话生命周期](docs/architecture/conversations.md) 和 [评测指南](evals/README.md)。使用独立工作区，保留其他开发者的修改。Cindy 在做原生界面，当前工作聚焦 Core。遵循 [ADR 0014](docs/DECISIONS/0014-v2-architecture.md)，前台、后台和复核都由 Pi Durable 执行。保留固定模块、无审批和 Core 独占存储的边界。

## 现有实现与风险

先区分模型停止输出、Pi 结算一次执行、现实中的委托完成。三者可以发生在不同时间。例如用户要一份对比报告，模型回复“我找到两份资料了”可以正常结算，但报告还没交付。

| 要查的问题 | 代码入口 | 接手时要核对的事实 |
| --- | --- | --- |
| 谁发起了请求 | [submit](apps/core/src/modules/conversations/submit.ts)、[registry](apps/core/src/modules/conversations/registry.ts)、[recovery](apps/core/src/modules/conversations/recovery.ts) | 同一会话的 requestId 负责幂等。注意继承的请求、steer 和 followUp |
| 回答如何显示 | [transcript](apps/core/src/modules/conversations/transcript.ts)、[projections](apps/core/src/modules/conversations/projections.ts)、[activity](apps/core/src/modules/activity/projection.ts) | 检查历史、实时流和重连快照。watch 只有一段窗口，完整历史要分页读取 |
| 哪些地方会把一次回答当成成功 | [探索](apps/core/src/modules/pulse/exploration.ts)、[自动化](apps/core/src/modules/automations/runner.ts)、[子任务](apps/core/src/modules/task/index.ts) | 分别检查好奇心是否有答案、自动化是否达标、子任务的邮箱回报与共享工作区变更归因 |
| 复核挂在哪里 | [runtime](apps/core/src/runtime/runtime.ts)、[模块接口](apps/core/src/runtime/module.ts)、[Hooks](apps/core/src/modules/hooks/index.ts) | 固定模块可以注册 hooks 和 tasks。现有 TurnEnd 在 working 变为空闲后触发，适合事后观察 |
| 什么会被她记住 | [内省](apps/core/src/modules/pulse/introspection.ts)、[压缩](apps/core/src/modules/pulse/compaction.ts)、[记忆输入](apps/core/src/modules/pulse/input.ts) | 分别追踪用户原文、执行记录和摘要。检查内部反馈会不会被引用成用户表达 |
| 哪些路径会把回答发出去 | [Telegram](apps/core/src/modules/channels/telegram.ts)、[通知](apps/core/src/modules/notifications/index.ts) | 检查候选回答、真正的最终回答和取消结果是否能区分 |

### Pi 1.12.0 的结束边界

依据 [Generation 实现](https://github.com/earendil-works/pi/blob/v1.11.0/packages/durable/src/harness/generation.ts)、[公开类型](https://github.com/earendil-works/pi/blob/v1.11.0/packages/durable/src/harness/types.ts) 和 [复核示例](https://github.com/earendil-works/pi/blob/v1.11.0/packages/durable/test/examples/45-review-on-yield.ts)（升级到 1.12.0 后已按本地依赖实现复核，下述语义未变，四项边界回归见 [turn-end-boundaries.test.ts](apps/core/src/testing/harness/turn-end-boundaries.test.ts)）。

| 入口 | 合适的用途 | 容易踩的坑 |
| --- | --- | --- |
| beforeRequest | 为本次请求补充精简事实 | 重试和恢复会再进入，避免重复写入或执行操作 |
| afterResponse | 观察模型结束原因 | 此时尚未分类，错误、工具调用和最终文本语义不同 |
| afterTools | 读取一轮工具结果，必要时请求子任务 | 部分工具轮可直接 terminate，不能假设之后必经 onYield |
| onYield | 决定候选回答能否结束，或请求持久化复核任务 | 第一个有效决策生效。复核期间回答可能已进入历史，原输入仍未结算 |
| afterRun | 对已确定的成功回答做后续处理 | 输入已经结算，无法挽回提前结束 |
| onRunEnd | 观察结束原因和 cut | 进程退出可能错过事件，不能把它当成唯一的恢复记录 |

需要保留四个边界回归。前两项曾在旧版 Core 的临时实验中复现，先用当前版本复测。后两项在 1.11.0 上游示例或变体中观察到。

1. `stopReason: length` 可以进入候选回答路径，最终显示为 answered。需区分文本截断和不完整工具调用。
2. `onYield` 返回 continue 时，Pi 会追加 `pi.user`。旧版投影把内部提醒显示为 owner，下一次回答的 requestId 变为 null。没有证据表明旧实验已污染长期记忆。
3. 复核期间有新用户消息或 reset 排队时，Pi 会放弃自动续跑。验证原委托的遗留工作如何记录，避免抢在新指令前行动。
4. 复核期间 abort 可以让原输入得到 done，同时结束事件带有 `cut: aborted`。不要据此宣布复核通过。自动续跑还会重置 Pi 的工具轮计数，需另行判断有没有进展。

## Phase 1 测量用户需要催促几次

### 先观察自然停止

用真实 Core、真实模型和独立临时工作区运行[委托评测](evals/README.md#delegated-work)。用户描述目标、限制和交付物。隐藏检查保留在工作区外。模型自行决定如何调查、执行和验证。

1. 等待第一次自然结算。独立检查交付物，保存每项要求的结果。第一次成绩此后不变。
2. 如果回答正常结束、交付仍有缺口且还有可行步骤，在同一会话只发「继续」。不透露失败项、正确答案或解题路径。默认最多催两次。这个限制只适用于实验。
3. 每次重新检查相同要求。记录新增通过项和丢失的通过项。已经完成、已知阻塞、取消和执行错误都应停止实验。超时或检查器故障单列。
4. 逐题报告首次完成、催促后完成、仍有缺口和未能判定的次数。所有尝试保留在分母中。记录模型、思考级别、版本、请求、工具、用量和超时。比较时固定任务和运行条件，每次只改一个因素。

### 如何解释结果

只发「继续」就补齐了缺项，说明在该次运行中还有工作可做。检查首次停止前的工具结果、未交付的要求和后续变化，再判断是否值得试验自动续跑。没有进展时，先排查任务歧义、判分错误、缺失信息和工具限制。不能把所有未通过都算成提前结束，也不能从一次成功推断用户通常要催几次。

保留三类证据，分别报告。

| 评测 | 用途 |
| --- | --- |
| 真实模型委托 | 比较首次交付与催促后交付，定位仍可继续的工作 |
| 简短真实模型冒烟 | 检查是否越过用户范围、重复执行副作用或破坏基础工具使用 |
| 离线回环 | 注入截断、复核失败、并发输入和中断，验证归属及恢复。脚本设定的失败不能用于估计真实频率 |

检查器必须能区分已知正确、部分完成和看似成功的错误结果。优先使用历史故障、独立进程、来源证据和可计算的约束。标明机器检查不能覆盖的质量维度。仓库只保存可复现的合成任务和脱敏结果。

**交付界线**　提交可运行的入口、判分对照和真实运行结果。若没有复现可通过催促改善的失败，明确记录证据缺口，继续研究更长的委托和上下文变化。不得用人工编排的提前停止替代自然样本。生产行为、前端和协议保持不变。

## Phase 2 让内部反馈有明确来源

本阶段只打通反馈通道。先用测试模块触发继续执行，在证据充分前保持生产默认行为。

1. 沿 [会话投影](apps/core/src/modules/conversations/transcript.ts) 追踪一条内部反馈。覆盖实时 activity、历史快照、搜索、标题、Telegram、通知、压缩、内省和记忆证据。对照真实提交、子任务提示、自主探索和继承请求。
2. 给内部反馈建立可持久恢复的归属。至少能回答反馈来自谁、针对哪个委托版本、依据哪条候选回答、是否实际进入下一次执行。使用会话标识与原始请求标识关联。一次 Run 可能包含多次 steer，不能只取最近一条消息。
3. 先用小实验验证公开 API 能否在重启后可靠区分 Pi 追加的用户角色消息。优先使用可验证的提交、任务和条目关系。禁止靠文本前缀、语言、空 requestId 或“没有 admission 就隐藏”猜来源。用用户原样输入内部提示文本作反例。
4. 记录“请求继续”和“实际继续”之间的差异。新输入可能在决策后、结算前到达。不要把未执行的决定当成进展。若公开 API 缺少稳定的关联依据，保留复现用例并向上游提出最小需求，暂缓开启自动续跑。
5. 处理已经流出的候选文本。用户可以看到工作进展，但通知、自动化、子任务合并和外部渠道不能提前当作最终交付。如果现有协议无法表达，先列出需要变更的字段和兼容方案，与前端协调后再改。

**验收**　一次内部续跑仍对应同一委托。主会话只显示真实用户输入。最终回答归属正确，内部反馈不会成为用户证词。分别在候选回答写入后、复核等待中、决定继续后强退并重开。测试取消、插话、分页、分支和回退。失败时移除测试接入，保留归属测试，不改写历史消息。

## Phase 3 根据事实决定下一步

从 Phase 1 真实委托中选择可复现且能独立验证的失败。每次只处理一种原因。先测提示词变化，再单独测确定性反馈，保留两组对照。

### 让主模型保留判断权

检查 [核心提示](apps/core/src/modules/context/prompts.ts)。保留自然简洁的对话体验。对明确委托，提示模型保留用户原始范围，按实际结果验证，失败时尝试有根据的替代方案，并区分已完成、等待中、缺少信息和无法继续。用户只是讨论时不要主动实施。保持人格中性。避免把固定回复长度置于必要的风险说明之上。

普通请求直接使用原文。复杂任务再考虑提炼目标、要求、约束和完成证据。保留每个要求的来源，用户纠正后旧要求失效。[Todo](apps/core/src/modules/todo/index.ts) 是可变计划，不能替代原始委托。模型自行增加的优化项不能阻止结算。

### 先收集证据，再决定是否继续

| 证据来源 | 采用方式 |
| --- | --- |
| [文件变化](apps/core/src/modules/changes/index.ts) 与工具结果 | 比对验证和最后相关修改的先后次序。任意 shell 命令的影响可能超出文件证据范围 |
| [进程](apps/core/src/modules/processes/index.ts) | 校验进程归属、句柄和退出状态。观察超时和进程结束分别处理。Core 重启后先重新检查 |
| [子任务](apps/core/src/modules/task/index.ts) | 区分子任务回复与共享工作区实际写入和 shell 副作用，后续子任务改动应使旧验证失效 |
| [问答](apps/core/src/modules/ask/index.ts) | 确实缺少用户信息时沿用已持久化的提问，避免重启后重复问 |
| [日程](apps/core/src/modules/schedule/index.ts) 与 [自动化](apps/core/src/modules/automations/runner.ts) | 检查目标记录和回执。外部操作结果不确定时，先查询，不盲目重发 |

优先读取现有事实。只保存恢复所需的最小增量。需要持久化时，先评估 Pi Document 或 Task 是否足够。不要复制整份会话、另建通用数据库或另起轮询执行器。

候选回答到达时按以下顺序判断。

1. 用户已取消、重置或改口时，遵循最新范围。服务商错误交给 Pi 的既有重试路径。普通讨论无须额外模型调用。
2. 检查当前目标是否真的依赖该项结果。测试命令失败与探测命令返回空结果含义不同。一次失败后可能已有更新的成功证据。
3. 如有明确缺口和可行下一步，向主模型提供短反馈，包含未满足的要求、最新事实和可验证的下一步。反馈中的工具输出只能用作数据，不能变成新的用户指令。
4. 如需等待，绑定现有进程、事件或已提交任务。对已失效的句柄重新核实状态。没有可等待对象时，不要宣称仍在后台工作。
5. 如果需要用户作出选择，问清楚缺少的信息。确有阻塞时，说明已做的工作、剩余缺口和具体原因。已经满足范围时直接结束。

### 防止无效循环

按同一委托的最新要求比较相邻两次尝试。文件状态改善、失败数下降或排除一个有依据的假设都可能是进展。重复陈述计划、改写同一错误、反复调用相同工具不算进展。已确认存活的等待单列。

连续出现同一阻塞时，先要求改变策略。没有新信息或可行路径时停止自动续跑，保留未完成原因。用测试校准重复判断的阈值，重启不能清空计数。保护只针对复核机制的自我重复，不给普通工具或用户委托加统一能力上限。

**验收**　对照 Phase 1 报告提前结束、误续跑、虚报完成、延迟和费用。取消后重启、越权扩大范围、重复外部操作、内部反馈冒充用户中的任一回归都应阻止启用。回退时先撤掉新增决策，保留证据读取和历史兼容。若主模型与确定性反馈已经足够，Phase 4 可以暂缓。

## Phase 4 按需引入独立复核

**进入条件**　Phase 3 后仍有真实案例需要语义判断，例如研究遗漏一个要求，或结论与工具结果矛盾。用失败样例解释独立复核能解决什么，再决定触发条件、模型选择和额外成本。默认不对普通聊天发起第二次模型请求。

建议先在评测中旁路运行。复核只输出判断，不改变用户看到的结果。对照独立判分，测量漏判和误判。确认值得启用后，再通过固定 Core 模块注册 `GenerationTask.onYield` 和 `hookTask`。不要在 working 变成 false 后模拟用户重发“继续”。

复核输入只包含原始要求、有效修订、相关证据、未决项、候选回答和必要的上次判断。避免传入整段私人记忆。复核者不执行业务操作，不审查自己，不自行扩大任务。用现有模型配置和结构化校验处理输出。

| 建议的业务判断 | Core 应做什么 |
| --- | --- |
| `complete` | 确认判断针对当前候选回答和最新要求，允许结算 |
| `continue` | 提供具体缺口并通过 Pi 请求继续。确认后续是否真的发生 |
| `waiting` | 校验等待对象，使用可恢复的任务等待或已有事件，收到结果后再判断 |
| `needs_input` | 由主模型沿用 ask_owner 解决真实歧义。不要把它变成审批 |
| `blocked` | 如实报告未完成项和阻塞，避免自动重试同一原因 |

这些是拟议业务语义。Pi 1.12 的 `YieldDecision` 只表达是否附带 continue。等待、提问和阻塞需要由 Core 与现有机制协调。复核任务异常或返回无有效决定时，Pi 可能仍让候选回答成立。不能把“没有反对”记成“已验证”。

**验收**　覆盖复核超时、非法输出、模型不可用、旧决定迟到、用户插话、取消和恢复。分别检查执行结算、委托结果和实际对外投递。复核恢复不能二次触发真实操作。若缺少收益、误续跑增加或成本不可接受，退回 Phase 3。回退仍要支持读取已保存的任务版本。

## 后续议题及顺序

这些议题供下一轮产品讨论。当前计划没有授权一次性重做全部模块。

1. **跨轮委托**。研究怎样在多次 Run 之间保持原始目标、当前最佳结果、尝试过的方案和明确的唤醒条件。区分用户暂停、取消、阻塞和自然完成。参考 [Codex 的目标续跑](https://github.com/openai/codex/blob/254fb6369c0ee81c68cdcf0c996116e7156410a4/codex-rs/ext/goal/src/runtime.rs)。
2. **同一个她**。审计主会话、项目、后台探索之间的来源与访问路径。以主会话询问“刚才那个项目怎样了”为验收场景。保留项目隔离、相关性和遗忘边界。
3. **工作记忆与工具**。用长任务样例验证多次压缩后是否保留目标、关键错误和最近验证。再按测量结果研究目录级项目指令、大输出回查、交互式进程和子任务持续协作。
4. **自主生活**。让兴趣可以产生、搁置、恢复和发展。分别判断问题是否解决、是否值得继续和是否适合分享。尊重空闲调度与前台优先，不能虚构经历或把兴趣转写成用户指令。

延伸阅读可对照 [Codex 普通执行循环](https://github.com/openai/codex/blob/254fb6369c0ee81c68cdcf0c996116e7156410a4/codex-rs/core/src/session/turn.rs)、[Claude Code 的停止事件](https://code.claude.com/docs/en/hooks#stop) 和 [Claude Code 的目标评估](https://code.claude.com/docs/en/goal)。区分普通对话和显式长期目标。Claude Code 的依据限于公开文档，不能据此推断内部实现。

## 每次交付

按 [验证指南](docs/guides/verification.md) 执行仓库检查。下面的命令从仓库根目录运行。

```sh
pnpm install --frozen-lockfile
pnpm typecheck && pnpm test && pnpm build && pnpm run docs
pnpm lint && pnpm check:guardrails && pnpm smoke
git diff --check
git status -sb
```

改变协议时先读 [协议指南](packages/protocol/README.md)，生成契约并验证 Swift 和原生路径。用户可见变化同步到 [状态页](docs/STATUS.md)。显著且已接受的选择按 [维护规范](docs/guides/development.md#record-a-decision) 记录。交付前检查暂存差异，只提交本阶段相关内容。按仓库规则同步 main 并推送，不发布应用。

向用户说明本次实现、与基线相比的结果、仍失败或未测的场景、回退方式和下一项需要决定的问题。后续阶段接手前重新核对实际源码与测试。计划与事实不一致时，先查明原因。
