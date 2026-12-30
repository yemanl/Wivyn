import Testing
@testable import WivynKit

private func tool(
  _ name: String, _ arguments: [String: JSONValue] = [:], status: TranscriptItem.Tool.Status = .done, live: Bool = false,
  output: String = "", details: JSONValue? = nil, seq: Int = 0
) -> TranscriptItem.Tool {
  .init(seq: seq, live: live, callId: "c\(seq)", name: name, arguments: .object(arguments), status: status, output: output,
    truncated: false, details: details, contentType: .text)
}

@Test func aCallThatLostItsResultIsInterruptedNotRunning() {
  #expect(Step(tool("read", status: .running, live: true)).state == .running)
  #expect(Step(tool("read", status: .running, live: false)).state == .interrupted)
  #expect(Step(tool("read", status: .pending, live: false)).state == .interrupted)
  #expect(Step(tool("ask_owner", status: .running, live: true)).state == .waiting)
  #expect(Step(tool("bash", status: .error)).state == .failed)
}

@Test func aFailedCommandSaysItsExitCode() {
  #expect(Step(tool("bash", status: .error, details: .object(["exitCode": .number(2)]))).meta == [StepMeta("exit 2", .failed)])
  #expect(Step(tool("bash", status: .error, output: "boom\nCommand exited with code 127")).meta == [StepMeta("exit 127", .failed)])
  #expect(Step(tool("bash", status: .error, output: "timed out")).meta == [StepMeta("failed", .failed)])
  #expect(Step(tool("bash", status: .done, details: .object(["exitCode": .number(0)]))).meta.isEmpty)
}

@Test func imageGenerationMcpCallRecognizesPromptAndRatio() {
  let step = Step(tool(
    "connector_call",
    [
      "connector": .string("magpie-image"),
      "tool": .string("generate_image"),
      "arguments": .object([
        "prompt": .string("A serene wisteria garden at dusk"),
        "aspect_ratio": .string("16:9"),
      ]),
    ],
    status: .running,
    live: true
  ))
  #expect(step.isImageGeneration)
  #expect(!step.isImageGenerationPoll)
  #expect(step.doing == "Generating image")
  #expect(step.imagePrompt == "A serene wisteria garden at dusk")
  #expect(step.imageAspectRatio == "16:9")

  let poll = Step(tool("connector_call", ["connector": .string("magpie-image"), "tool": .string("generation_result")], status: .running, live: true))
  #expect(poll.isImageGeneration)
  #expect(poll.isImageGenerationPoll)
  #expect(poll.doing == "Waiting for image")
}

@Test func diffLinesKeepTheirNumbersAndIndentation() {
  let lines = DiffLine.parse(" 9 import a\n-10   old()\n+10   new()\n+11 \n   ...\n 40 }")
  #expect(lines == [
    DiffLine(kind: .context, number: 9, text: "import a"),
    DiffLine(kind: .removed, number: 10, text: "  old()"),
    DiffLine(kind: .added, number: 10, text: "  new()"),
    DiffLine(kind: .added, number: 11, text: ""),
    DiffLine(kind: .gap, number: nil, text: ""),
    DiffLine(kind: .context, number: 40, text: "}"),
  ])
  let edit = Step(tool("edit", ["path": .string("a.ts")], details: .object(["diff": .string("-1 a\n+1 b\n+2 c")])))
  #expect(edit.meta == [StepMeta("+2", .added), StepMeta("−1", .removed)])
}

@Test func grepHitsGroupByFile() {
  let hits = SearchHits.parse("src/a.ts:3: console.log(1)\nsrc/a.ts:9:   console.log(2)\nsrc/b.ts:1: x: 1\n…and 4 more lines; narrow the search.")
  #expect(hits.files.map(\.path) == ["src/a.ts", "src/b.ts"])
  #expect(hits.files[0].lines == [.init(number: 3, text: "console.log(1)"), .init(number: 9, text: "  console.log(2)")])
  #expect(hits.files[1].lines == [.init(number: 1, text: "x: 1")])
  #expect(hits.more == "4 more matches not listed")
  #expect(SearchHits.parse("No lines match foo.").files.isEmpty)
  #expect(SearchHits.parse("a/b.swift\nc.swift").files.map(\.path) == ["a/b.swift", "c.swift"])
}

@Test func aRunSaysWhatItDidInOneLine() {
  let items: [TranscriptItem] = [
    .reasoning(.init(seq: 0, live: false, text: "先看看")),
    .tool(tool("read", ["path": .string("a.ts")], seq: 1)),
    .tool(tool("read", ["path": .string("b.ts")], seq: 2)),
    .tool(tool("read", ["path": .string("a.ts")], seq: 3)),
    .tool(tool("grep", ["pattern": .string("x")], seq: 4)),
    .tool(tool("edit", ["path": .string("a.ts")], seq: 5)),
    .tool(tool("bash", ["command": .string("pnpm test")], seq: 6)),
    .tool(tool("bash", ["command": .string("pnpm test")], seq: 7)),
  ]
  #expect(Step.summary(items) == "Read 2 files, searched once, edited 1 file, ran 2 commands")
  #expect(Step.summary([.tool(tool("read", ["path": .string("a.ts")], status: .error))]) == "Tried 1 step")
  #expect(Step.summary([.reasoning(.init(seq: 0, live: false, text: "嗯"))]) == "Thought it over")
}

@Test func questionsAndTodosReadFromTheirArguments() {
  let ask = Step(tool("ask_owner", [
    "question": .string("几点出发？"),
    "options": .array([.object(["label": .string("九点")]), .object(["label": .string("七点"), "description": .string("人少")])]),
    "allowText": .bool(false),
  ], details: .object(["answer": .string("七点")])))
  #expect(ask.question.options.map(\.label) == ["九点", "七点"])
  #expect(ask.question.allowsText == false)
  #expect(ask.question.answer == "七点")

  let todo = Step(tool("todo_write", ["todos": .array([
    .object(["content": .string("一"), "status": .string("completed")]),
    .object(["content": .string("二"), "status": .string("in_progress")]),
  ])]))
  #expect(todo.todos.map(\.status) == [.completed, .inProgress])
  #expect(todo.meta == [StepMeta("1/2")])
}

@Test func addressesDropTheirScheme() {
  #expect(Step.address("https://www.example.com/guide/kamakura?x=1") == "example.com/guide/kamakura")
  #expect(Step.address("https://example.com/") == "example.com")
}

@Test func subagentTasksShowKindTargetAndSummary() {
  let first = Step(tool(
    "spawn_agent",
    ["task_name": .string("schema_audit"), "message": .string("Find protocol schemas")],
    status: .done,
    output: "{\"task_name\":\"schema_audit\",\"agent_path\":\"/root/schema_audit\"}",
    details: .object([
      "agent_id": .string("00000000-0000-0000-0000-000000000001"),
      "task_name": .string("schema_audit"),
      "agent_path": .string("/root/schema_audit"),
      "conversationId": .string("00000000-0000-0000-0000-000000000011"),
      "mode": .string("shared"),
      "fork_turns": .string("all"),
    ])
  ))
  #expect(first.kind == .task)
  #expect(first.verb == "Delegate")
  #expect(first.doing == "Delegating")
  #expect(first.target == "/root/schema_audit")
  #expect(first.meta.isEmpty)

  let second = Step(tool(
    "spawn_agent",
    ["task_name": .string("docs_update"), "message": .string("Update module docs")],
    status: .done,
    output: "{\"task_name\":\"docs_update\",\"agent_path\":\"/root/docs_update\"}",
    details: .object([
      "agent_id": .string("00000000-0000-0000-0000-000000000002"),
      "task_name": .string("docs_update"),
      "agent_path": .string("/root/docs_update"),
      "conversationId": .string("00000000-0000-0000-0000-000000000012"),
      "mode": .string("shared"),
      "fork_turns": .string("all"),
    ]),
    seq: 1
  ))
  #expect(second.verb == "Delegate")
  #expect(second.doing == "Delegating")
  #expect(second.target == "/root/docs_update")
  #expect(Step.summary([.tool(first.tool), .tool(second.tool)]) == "Delegated 2 agents")

  let waitMailbox = Step(tool(
    "wait_agent",
    ["timeout_ms": .number(30000)],
    status: .done,
    output: "{\"message\":\"Agent updates received in your mailbox.\",\"timed_out\":false}",
    details: .object([
      "message": .string("Agent updates received in your mailbox."),
      "timed_out": .bool(false),
    ]),
    seq: 2
  ))
  #expect(waitMailbox.verb == "Wait for agents")
  #expect(waitMailbox.doing == "Waiting for agents")
  #expect(waitMailbox.meta.isEmpty)

  let waitTimedOut = Step(tool(
    "wait_agent",
    ["timeout_ms": .number(10000)],
    status: .done,
    output: "{\"message\":\"Timed out\",\"timed_out\":true}",
    details: .object([
      "message": .string("Timed out"),
      "timed_out": .bool(true),
    ]),
    seq: 3
  ))
  #expect(waitTimedOut.meta == [StepMeta("timed out")])

  let sendMsg = Step(tool(
    "send_message",
    ["target": .string("/root/schema_audit"), "message": .string("Check edge cases")],
    status: .done,
    seq: 4
  ))
  #expect(sendMsg.verb == "Message agent")
  #expect(sendMsg.doing == "Messaging agent")
  #expect(sendMsg.target == "/root/schema_audit")

  let followup = Step(tool(
    "followup_task",
    ["target": .string("/root/docs_update"), "message": .string("Add examples")],
    status: .done,
    seq: 5
  ))
  #expect(followup.verb == "Follow up")
  #expect(followup.doing == "Following up")
  #expect(followup.target == "/root/docs_update")

  let interrupt = Step(tool("interrupt_agent", ["target": .string("/root/docs_update")], status: .done, seq: 6))
  #expect(interrupt.verb == "Interrupt agent")
  #expect(interrupt.doing == "Interrupting agent")
  #expect(interrupt.target == "/root/docs_update")

  let list = Step(tool("list_agents", ["path_prefix": .string("/root")], status: .done, seq: 7))
  #expect(list.verb == "List agents")
  #expect(list.doing == "Listing agents")
  #expect(list.target == "/root")

  let dryRunSpawn = Step(tool(
    "spawn_agent",
    ["task_name": .string("try_refactor"), "mode": .string("dry_run"), "message": .string("Try refactor")],
    status: .done,
    details: .object([
      "agent_id": .string("00000000-0000-0000-0000-000000000020"),
      "task_name": .string("try_refactor"),
      "agent_path": .string("/root/try_refactor"),
      "conversationId": .string("00000000-0000-0000-0000-000000000021"),
      "mode": .string("dry_run"),
      "fork_turns": .string("all"),
    ]),
    seq: 8
  ))
  #expect(dryRunSpawn.meta == [StepMeta("dry run")])

  let applyBranch = Step(tool(
    "agent_branch",
    ["action": .string("apply"), "branch": .string("t-a1b2c3d4-t1-ab12")],
    status: .done,
    output: "Applied",
    details: .object([
      "action": .string("apply"),
      "branch": .string("t-a1b2c3d4-t1-ab12"),
      "changedFiles": .array([.string("a.ts")]),
      "mergedFiles": .array([.string("b.ts")]),
    ]),
    seq: 9
  ))
  #expect(applyBranch.verb == "Apply branch")
  #expect(applyBranch.doing == "Applying branch")
  #expect(applyBranch.target == "t-a1b2c3d4-t1-ab12")
  #expect(applyBranch.meta == [StepMeta("1 file"), StepMeta("1 merged", .added)])

  let discardBranch = Step(tool(
    "agent_branch",
    ["action": .string("discard"), "branch": .string("t-a1b2c3d4-t1-ab12")],
    status: .done,
    seq: 10
  ))
  #expect(discardBranch.verb == "Discard branch")
  #expect(discardBranch.doing == "Discarding branch")
  #expect(Step.summary([.tool(applyBranch.tool), .tool(discardBranch.tool)]) == "Applied 1 branch, discarded 1 branch")
}

@Test func transcriptBlockGroupingSeparatesBackgroundReportsFromOwnerMessages() {
  let reportSource = MessageSource(taskId: "bg-1", status: .finished)
  let ownerMsg = TranscriptItem.Message(seq: 0, requestId: "req-owner", live: false, role: .owner, text: "Hello")
  let reportMsg = TranscriptItem.Message(
    seq: 1,
    requestId: "req-report",
    live: false,
    role: .owner,
    text: "Background task finished",
    source: reportSource
  )
  let replyMsg = TranscriptItem.Message(seq: 2, requestId: "req-report", live: false, role: .wivyn, text: "Noted")

  let blocks = TranscriptBlock.group(
    [.message(ownerMsg), .message(reportMsg), .message(replyMsg)],
    turns: [
      Turn(requestId: "req-owner", message: "Hello", status: .answered, placed: true),
      Turn(requestId: "req-report", message: "Background task finished", status: .answered, placed: true, source: reportSource),
    ]
  )
  #expect(blocks == [.owner(ownerMsg), .report(reportMsg), .wivyn(replyMsg)])
}
