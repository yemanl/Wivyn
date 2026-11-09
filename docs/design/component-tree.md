# 产品组件树

> **Outdated.** The React component tree of the Electron renderer, replaced by the native app in [ADR-0019](../DECISIONS/0019-native-core.md).

状态：**与代码同步（WIVYN-75，2026-11-07）。** 旧的 Frontend v2 规划（收件箱、任务、Routines、记忆、MCP/Web/后台运行设置、确认卡）已随功能一起删除，历史见 git。新功能不再往这棵树上硬接：Vine 通过 Pergola 的 Vine 注册表贡献工具视图、设置分区和页面（WIVYN-79）。

每个节点是一个组件，下一行写它调用的 Vine 方法（`vine.method`，经 `window.wivyn.call`）和所在目录。

## 树

```text
Wivyn
│
├─ AppShell 外壳：44px 标题条（红绿灯、侧栏开关、对话标签）+ 内嵌侧栏 + 主卡片　src/app-shell/
│  ├─ EngineStatus 引擎状态：断开时整窗只读　方法 models.readiness
│  ├─ TabStrip 对话标签：打开、切换、关闭
│  └─ AppSidebar 侧栏
│     ├─ 品牌菜单（小藤团子 + 设置）、新对话、新项目对话　方法 conversations.create、desktop.chooseDirectory、conversations.update
│     └─ ConversationGroups 对话分组：置顶 / 按项目 / 日常 / 已归档
│        │  方法 conversations.list、conversations.select，事件 conversations.changed
│        ├─ PinnedGroup 置顶：拖拽或键盘排序、丢失回复后重试　方法 pins.read、pins.set、pins.reorder
│        └─ ConversationRow 对话行：就地改名、置顶、归档/恢复　方法 conversations.update
│
├─ ConversationPage 对话页（月下紫藤背景）　src/transcript/、src/composer/
│  ├─ ConversationTranscript 对话记录：分页、贴底跟随、回到最新、按对话记住阅读位置
│  │  │  方法 conversations.snapshot
│  │  ├─ Message 消息：owner 的气泡；Wivyn 的 Markdown（链接和文件路径经 openLink 打开）　src/markdown/
│  │  ├─ TraceRow 工作轨迹：按内容类型（terminal、diff、file、text、json）展开，不按工具名　src/trace/
│  │  ├─ AskCard Wivyn 问你：ask Vine 为 ask_owner 注册的工具视图　方法 ask.answer　src/vines/ask/
│  │  ├─ TurnChanges 本轮改动：每个文件打开它的 diff
│  │  └─ LiveActivity 实时过程：排队、重试、重连、正在运行的工具　方法 activity.attach / poll / detach
│  └─ Composer 输入框：草稿、输入法保护、同 ID 重试、停止、项目、模型、上下文用量
│        方法 conversations.submit、conversations.cancel、models.composer、models.choose
│
├─ SettingsPage 设置：各 Vine 注册的分区（模型 / 外观 / Vines / MCP / Graft / 归档 / 关于）　src/settings/、src/vines/
│     方法 models.settings、models.save、models.discover、models.test、graft.list、graft.read、mcp.list、trellis.vines、models.readiness
│
└─ Shared 共享
   ├─ 小藤团子 Dango：每轮的吉祥物与情绪　src/dango/
   ├─ WisteriaBackdrop 背景　src/backdrop/
   └─ components/ui：shadcn 与 AI Elements 组件，已按品牌修改
```

## 必须保留的行为

- Composer：输入法组字时不发送；结果未知时保留草稿和请求 ID；发送中 ≠ 已回答，失败 = 没有保存。
- Transcript：轮询不跳动；只在接近底部时跟随；每个对话记住阅读位置。
- 工具轨迹按内容类型显示，新 Vine 的工具不需要改界面。
- 控件保留稳定的无障碍名称，供桌面 smoke 测试定位。
