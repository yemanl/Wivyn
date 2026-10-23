# 产品组件树

状态：**草稿，待 owner 确认（WIVYN-2）。** 确认后按树拆 Frontend v2 的 M1/M2 issue：父子关系用 sub-issue，开发顺序用 blocking。

每个节点是一个组件。节点下面一行写：

- **方法**：调用的 `window.wivyn` 方法
- **参考**：起步用的库组件（见[技术栈](README.md#stack-one-library-per-job)）
- **用**：依赖的共享组件

功能来自旧 renderer（`git show 72899d6:docs/design/README.md` 的功能清单），布局按 owner 草图（左侧上中下三块侧栏 + 右侧主区域），颜色用[藤雾 token](README.md#tokens)，组件形态参考 [`wisteria-elements.html`](wisteria-elements.html)。这棵树不新增任何 Engine 能力。组件名是代码名，保留英文。

WIVYN-5 范围调整（2026-10-23）：owner 已取消对话内 Find。保留消息列表、可展开的工作轨迹、贴底跟随、回到最新和按对话记住阅读位置。结果阅读器的查找归 M2。

WIVYN-5 使用 [AI Elements Conversation](https://elements.ai-sdk.dev/components/conversation) 及其 ScrollButton，共用一份滚动状态；[Message](https://elements.ai-sdk.dev/components/message) 用于消息布局，模型文本按可选择的纯文本渲染。工作轨迹使用 [Chain of Thought](https://elements.ai-sdk.dev/components/chain-of-thought) 和 [Tool](https://elements.ai-sdk.dev/components/tool) 的仓库内源码，折叠沿用 Radix Collapsible，只展示实际公开的工具名称与状态。动效使用现有 Motion，遵守系统减少动态效果设置。消息、工作轨迹和阅读位置恢复已接入，待 owner 视觉确认。

WIVYN-6 范围调整（2026-10-23）：owner 决定暂不做 Composer 的停止。`window.wivyn` 没有取消对话回合的方法，发送中只显示忙碌状态；Composer 已接入：输入法保护、按对话保存草稿、回复丢失后先读快照再用同一 ID 原样重试，待 owner 视觉确认。停止在 [WIVYN-17](https://linear.app/yeman/issue/WIVYN-17/composer-stop-cancel-a-conversation-turn) 跟踪，等 Engine 支持后再接。

WIVYN-17（2026-10-23）：停止落地。Engine 新增私有 `turn_cancel`（v15），Composer 的发送按钮在回合进行中按 wisteria 规格交叉淡入淡出为停止（`data-prompt-mode` 标注 send/busy/stop/stopping 四态）；点击取消该对话所有未完成的生成（进行中的回合中止、排队中的消息撤下），已保存的消息不撤回，已生成的部分文本以「Wivyn · 已停止」保留在转写里。取消回复丢失时按同一请求 ID 读快照核对，不盲发。转写数据提升为共享 store，Composer 只读订阅，全程单一活动流 watcher。待 owner 视觉确认。

WIVYN-19（2026-10-23）：Routine 编辑落地。RoutineDetail 增加 编辑：标题、指令、一次/每天/每周（IANA 时区与星期；「一次」按时区把墙上时刻换算成 UTC 瞬间，夏令时空档拒绝、重叠取较早）、额度与能力。能力按 `proactive.capabilities` 核对：已保存但当前不可用的选择照样显示、移除后才能生成预览，名称变过的不自动勾上新名称。提交只生成提案：提案 ID 与全部内容在第一次提交时冻结，回复丢失锁定表单并原样重试（核对 Engine 回显）；冲突时读回当前计划展示，可取消或基于新版重新准备。额度字段抽为共享 [AllowanceFields](../../apps/renderer/src/lib/allowance.tsx)，NewTask 一并改用；能力选择仍各自实现。待 owner 视觉确认。

WIVYN-7（2026-10-23）：Confirmation 用 AI Elements Confirmation 的仓库内源码，按 Wivyn 自己的状态显示。批准只认 owner 的真实点击；不可撤销的影响（替换文件）需长按约 1.2 秒，提前松开取消。适配器覆盖文件 Action、Run now 和任务确认；本期只有卡片、适配器和预览（`preview/confirmation.html`），接入 ActionConfirmation、RoutinesView 和 NewTask 由各自的 issue 完成。待 owner 视觉确认。

WIVYN-8（2026-10-23）：InboxPage 分「动态」和「Routines」两个标签。动态按 需要你 / 今天 / 更早 分组，筛选只留 Engine 支持的 全部 / 未读 / 已隐藏（不按类型筛，避免空页翻页）；行由共享 WorkRow 构成，读取目标拿标题，原地展开详情，悬停给 已读/未读、隐藏。Routines 不用筛选，按 进行中 / 已暂停 / 已结束 分组，待确认提案置顶，用 Confirmation 显示（「忽略」只在本窗口搁置，Engine 无拒绝）。本期未做：Run now（RunReceipt、RunNowRecovery）、RoutineEditor、RevisionConflict、ResultReference、FindBar、TasksView、后台运行开关。待 owner 视觉确认。

WIVYN-11（2026-10-23）：TasksView 成为收件箱的第三个标签「任务」（动态 / 任务 / Routines），头部放 当前 / 已归档 和「新任务」。任务属于对话，列表逐个对话读取后合并，按 需要你 / 进行中 / 已结束 分组；行原地展开为 TaskDetail（指令、来源、额度用量、进行中的实时过程、结果）。实时过程用 `execution.attachTask` 的独立活动流，只在行展开时连接。NewTask 不单独做 CapabilityPicker / AllowanceFields 组件，直接在表单里用 Checkbox 和数字输入；确认走 Confirmation，开始结果按 Main 保存的确认核对。TaskConfirmationRecovery 落地为「待核对」区，核对只读，采纳与重试都由 owner 点。ActionConfirmation 按待定问题 2 的设计在对话里就地确认（预览内容或差异；已结束的折叠）。`execution.tasks.create` 不用（待定问题 3）。新增 shadcn Select、Checkbox。待 owner 视觉确认。

WIVYN-9（2026-10-23）：MemoriesPage 头部放分类筛选（全部 / 关于你 / 项目 / 决定 / 经历）和「新记忆」；下面是自动记忆开关、搜索和按分类分组的 WorkRow（笔 = 你维护的，星 = Wivyn 学到的）。记忆最多 256 条，一次读完，不需要 Pager；搜索取 Engine 前 10 条。详情原地展开，学到的记忆可按需读取来源原话（Inspector 用 Quote 代替）。编辑原地进行，丢回复后草稿锁定、原样重试；遇到别的版本保留草稿并显示现存内容。遗忘用 Confirmation 长按。待 owner 视觉确认。

WIVYN-10（2026-10-23）：SettingsPage 分 Skills / MCP / Web / 后台运行 / 关于 五个标签，标签上带启用数或状态点。每个能力标签顶部是几条短须知，完整说明放在提示里。Skills 和 MCP 用 WorkRow，开关常驻行尾（WorkRow 新增 `control`）；Web、后台运行、关于用不展开的 SettingRow。信任 MCP 服务器、授权工具、开启 Web 都走 Confirmation，绑定屏幕上显示的指纹；关闭和撤销立即生效。Inspector 落地为共享只读查看器（Skill 说明、MCP schema；schema 默认显示参数列表，可切到原始 JSON）。每次修改只发一次，回复丢失不重发，重新读取后由 owner 再决定。owner 已于 2026-10-23 视觉确认。

## 树

```text
Wivyn
│
├─ AppShell 外壳：内嵌侧栏 + 主区域，54px 顶栏，切换页面
│  │  参考 shadcn Sidebar (inset)、react-resizable-panels
│  │
│  ├─ EngineStatus 引擎状态：Engine 是否可达、模型是否配置；断开时全部只读
│  │     方法 getHealth · 参考 prompt-kit System message · 用 StateNotice
│  │
│  ├─ DesktopNavigation 系统跳转：点托盘或系统通知后打开对应目标
│  │     方法 desktopStatus
│  │
│  └─ Sidebar 侧栏：上中下三块，像 Claude Code / Codex 桌面版　参考 shadcn Sidebar
│     ├─ SidebarFeatures 功能区（上）
│     │  ├─ NewConversation 新对话：新建并选中
│     │  │     方法 createConversation、selectConversation · 参考 shadcn Sidebar menu button
│     │  ├─ InboxLink 收件箱入口：未读数
│     │  │     方法 proactive.inboxFiltered · 参考 shadcn Sidebar menu badge
│     │  └─ MemoriesLink 记忆入口
│     ├─ SidebarConversations 对话区（中）：Engine 目前没有“项目”，先只放对话
│     │  └─ ConversationList 对话列表：置顶 / 最近 / 已归档
│     │     │  方法 listConversations、selectConversation · 参考 shadcn Sidebar group
│     │     ├─ PinnedGroup 置顶组：拖拽或键盘排序、取消、容量上限、结果未知时重试
│     │     │     方法 pins.read、pins.set、pins.reorder · 参考 dnd-kit Sortable
│     │     └─ ConversationRow 对话行：标题、归档状态、置顶开关、就地改名
│     │           方法 pins.set · 参考 shadcn Sidebar menu item、Dropdown menu
│     └─ SidebarFoot 底部（下）：设置入口
│
├─ ConversationPage 对话页
│  ├─ ConversationHeader 标题栏：改名、归档/恢复、置顶、信息
│  │  │  方法 updateConversation、pins.set · 参考 shadcn Button、Tooltip
│  │  └─ ConversationInfo 对话信息：对话 ID；本地存储，可能发给模型服务商
│  │        参考 shadcn Popover
│  ├─ Transcript 对话记录：已保存的消息、发送中、失败；轮询不跳动；回到最新；按对话记住阅读位置
│  │  │  方法 getConversation · 参考 AI Elements Conversation、ConversationScrollButton
│  │  │  用 StateNotice
│  │  ├─ Message 消息：聊天气泡，用户靠右、Wivyn 靠左，同一字号
│  │  │     参考 AI Elements Message
│  │  └─ ResultReference 引用结果：把任务结果带进对话做追问，仍需手动发送
│  │        方法 proactive.reference · 参考 AI Elements Inline citation · 用 WorkRow
│  ├─ ActivityTrace 工作过程：临时文本、工具结果和错误、断线重连；不会冒充最终回答
│  │     方法 capabilities.attach / poll / detach、execution.attachTask
│  │     参考 AI Elements Chain of Thought、Tool、Radix Collapsible · 用 TraceRow
│  ├─ ActionConfirmation 操作确认：本对话的文件 Action，预览、批准、拒绝、继续；过期、目标已变、结果未知
│  │     方法 capabilities.actions、decide、resume · 用 Confirmation
│  └─ Composer 输入框：4000 字、Enter 发送 / Shift+Enter 换行、输入法保护；结果未知时保留草稿和 ID 原样重试
│        方法 submitMessage · 参考 AI Elements Prompt Input、Cult UI 发送/停止 · 用 StateNotice
│
├─ InboxPage 收件箱（筛选：全部 / 需要你 / 结果 / Routines）
│  ├─ InboxFeed 动态：按 需要你 / 现在 / 今天 / 更早 分组；未读/隐藏分页；计数
│  │     方法 proactive.inboxFiltered · 参考 shadcn Toggle group · 用 WorkRow、Pager
│  ├─ InboxDetail 详情：原地展开；标为已读或隐藏；跳到对应任务、Routine 提案或 Action
│  │     方法 proactive.inboxItem、decideInbox、result · 用 ResultReader
│  │
│  ├─ TasksView 任务
│  │  ├─ TaskList 任务列表：分页、显示已归档、状态计数
│  │  │     方法 proactive.tasks、archive · 用 WorkRow、Pager
│  │  ├─ TaskDetail 任务详情：原始指令、状态、取消、关闭提醒（拒绝/核对）、实时过程、结果、再试一次
│  │  │     方法 proactive.task、closeAttention、result、execution.tasks.cancel
│  │  │     参考 AI Elements Task · 用 ActivityTrace、ResultReader、Inspector
│  │  ├─ NewTask 新任务：指令、可用能力、额度；冻结后复核，再提交
│  │  │     方法 proactive.capabilities、proactive.admit
│  │  │     用 CapabilityPicker、AllowanceFields、Confirmation
│  │  └─ TaskConfirmationRecovery 确认恢复：回复丢失后核对是否已提交；确认、重试、释放
│  │        方法 proactive.confirmations.* · 用 RecoveryPanel、Confirmation
│  │
│  └─ RoutinesView Routines
│     ├─ RoutineList 列表：分页、只看进行中；暂停、恢复、结束、立即运行
│     │     方法 proactive.routinesFiltered、pause、resume、end · 用 WorkRow、Pager
│     ├─ RoutineDetail 详情：已保存的计划和每次运行；打开某次运行的任务
│     │     方法 proactive.routine、occurrences · 用 Inspector、WorkRow
│     ├─ ProposalReview 提案确认：精确预览、确认、拒绝、倒计时；过期后重新准备
│     │     方法 proactive.pendingProposals、proposal、confirm · 用 Confirmation
│     ├─ RoutineEditor 编辑：标题、指令、一次/每天/每周、时区、星期、额度、修复失效能力
│     │     方法 proactive.propose、capabilities · 参考 shadcn Field、Native select
│     │     用 AllowanceFields、CapabilityPicker
│     ├─ RevisionConflict 版本冲突：查看更新的计划、取消，或基于它重新准备修改
│     │     方法 proactive.routine · 用 RecoveryPanel、Inspector
│     ├─ RunReceipt 运行回执：已预约 ≠ 任务成功；刷新、未知、打开任务
│     │     方法 proactive.runNow、occurrence、runNowRequests.legacyAck · 用 RecoveryPanel
│     └─ RunNowRecovery 立即运行恢复：核对、确认、重试、释放
│           方法 proactive.runNowRequests.* · 用 RecoveryPanel
│
├─ ActionDestination Action 详情页：从收件箱或结果链接打开原始 Action；不可用/断开、刷新、返回
│     方法 capabilities.actions、decide、resume · 用 Confirmation、StateNotice
│
├─ MemoriesPage 记忆
│  ├─ AutomaticMemorySwitch 自动记忆开关
│  │     方法 automaticMemory.status、setEnabled · 参考 shadcn Switch
│  ├─ MemoryList 记忆列表：分类、筛选、搜索、分页；紫色标记 = 你写的，灰色 = Wivyn 学到的
│  │  │  方法 memory.list、search · 用 WorkRow、Pager
│  │  ├─ MemoryDetail 详情：权限、来源证据、范围、版本
│  │  │     方法 memory.get · 用 Inspector
│  │  ├─ MemoryEditor 编辑：新建、修改、版本冲突
│  │  │     方法 memory.create、update · 参考 shadcn Field、Textarea
│  │  └─ ForgetMemory 遗忘：两步删除
│  │        方法 memory.remove · 用 Confirmation
│
├─ SettingsPage 设置
│  ├─ SkillsSection Skills：默认关闭、开关、替换和来源警告、查看说明
│  │     方法 capabilities.skills、setSkill、readSkill · 用 WorkRow、Inspector
│  ├─ WebAccessSection Web 访问：开启、撤销、需重启、隐私说明
│  │     方法 execution.webStatus、setWeb、revokeWeb · 用 WorkRow
│  ├─ McpSection MCP：服务器信任、连接/断开、错误；工具 schema、授权、身份变化、撤销
│  │     方法 execution.mcp.* · 用 WorkRow、Inspector、Confirmation
│  ├─ BackgroundSection 后台运行：托盘和通知开关，显示系统真实状态（不支持、被拒绝）
│  │     方法 proactive.resident、setResident、desktopStatus · 用 WorkRow
│  └─ AboutSection 关于：Engine 和模型服务状态、本地数据说明
│        方法 getHealth · 用 StateNotice
│
└─ Shared 共享组件（各页面都由它们拼成；一种形状通用所有情况，不按操作类型各做一张卡）
   ├─ StateNotice 状态提示：加载、空、失败、断开、结果未知，可带重试
   │     参考 prompt-kit System message、shadcn Alert、Skeleton
   ├─ WorkRow 通用行：图标、标题、说明、元信息、未读点；原地展开
   │     参考 shadcn Item、Collapsible
   ├─ TraceRow 过程行：图标、按时态写的标题、说明、可展开内容
   │     参考 AI Elements Chain of Thought / Tool、prompt-kit Text shimmer
   ├─ Inspector 只读查看器：可选中、有边界的文本（Skill 说明、记忆来源、MCP schema、计划）
   │     参考 shadcn Scroll area · 用 StateNotice
   ├─ FindBar 结果阅读器查找：字面匹配、计数、上下跳转、输入法安全；按阅读器记住查询
   │     参考 shadcn Input group
   ├─ Confirmation 确认卡：来源、标题、摘要、影响（+ ~ −）、条款、倒计时、回答；可撤销点击，不可撤销长按
   │     参考 AI Elements Confirmation · 用 StateNotice
   ├─ ResultReader 结果阅读：任务报告、来源、Action 链接、查找
   │     参考 AI Elements Message、Inline citation · 用 FindBar、Inspector
   ├─ RecoveryPanel 恢复面板：Engine 保存的事实和保留的请求分开显示，给出下一步（重试、确认、释放）
   │     参考 shadcn Alert、Button · 用 StateNotice
   ├─ AllowanceFields 额度输入：上限、预算，带范围、说明、错误
   │     参考 shadcn Field、Input
   ├─ CapabilityPicker 能力选择：任务或 Routine 可用的 Skill 和工具；显示失效的旧选择
   │     参考 shadcn Checkbox、Item · 用 StateNotice
   └─ Pager 分页：上一页 / 下一页
         参考 shadcn Pagination
```

## 方法覆盖

每个 `window.wivyn` 方法都在树里有归属。旧界面从没用过的：

- `proactive.inbox`、`proactive.routines`：已被带筛选的版本取代，不用。
- `execution.revokeWeb`：旧界面用 `setWeb(false)` 关闭；新界面在 WebAccessSection 里用它。
- `execution.tasks.create`、`list`、`get`：旧界面通过 `proactive.admit` 建任务，没用过这条路径。见待定问题 3。

## 必须保留的行为

来自 [DESIGN-PREVIEW](../DESIGN-PREVIEW.md#preserved-interaction-and-truth) 和旧功能清单：

- Composer：输入法组字时不发送；结果未知时保留草稿和 ID；发送中 ≠ 已回答，失败 = 没有保存。
- Transcript：轮询不跳动；只在接近底部时跟随；每个对话记住阅读位置。
- ConversationInfo：真实对话 ID；说明本地存储和可能发给模型服务商；不承诺离线或加密。
- RunReceipt、RunNowRecovery、TaskConfirmationRecovery：预约、调度、任务完成、清理是不同的事实，文案和按钮分开；读取不会自动采纳或重试。
- Confirmation：所有受限操作都经过它，带原始操作；重试用同一个身份。
- 控件保留稳定的无障碍名称，供桌面 smoke 测试定位。

## 开发顺序

上面的步骤阻塞下面的；同一步内可以并行。

1. M1 基础：StateNotice、WorkRow、TraceRow、Inspector
2. M1 外壳：AppShell、EngineStatus、Sidebar 及其三块
3. M1 对话：Transcript + Message、Composer、ConversationHeader + ConversationInfo
4. M1 工作：Confirmation → ActivityTrace、ActionConfirmation
5. M2 结果：FindBar、ResultReader、RecoveryPanel、Pager → InboxFeed、InboxDetail、ResultReference、ActionDestination、DesktopNavigation
6. M2 任务：AllowanceFields、CapabilityPicker → TasksView
7. M2 Routines：RoutinesView
8. M2 记忆和设置（不依赖 5–7）：MemoriesPage、SettingsPage

## 待定问题

1. **导航**：侧栏按草图分三块：上面放新对话、收件箱、记忆，中间放对话，下面放设置；任务和 Routines 在收件箱里；Skills、Web、MCP、后台运行归到设置。可以吗？
2. **文件 Action**：旧界面放在 "Skills & actions" 面板。这里改成在对话里就地确认。可以吗？
3. **`execution.tasks.create`**：不用，还是在输入框加“从当前对话发起任务”？
