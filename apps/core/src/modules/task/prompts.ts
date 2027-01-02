import { SUBAGENT_LIMITS } from '@wivyn/protocol';

export function deriveShortDescription(message: string, taskName: string): string {
  const firstLine = message
    .split(/\r?\n/)
    .map(line => line.trim())
    .find(Boolean);
  const candidate = firstLine ?? taskName;
  return candidate.length <= SUBAGENT_LIMITS.description
    ? candidate
    : `${candidate.slice(0, SUBAGENT_LIMITS.description - 3).trimEnd()}...`;
}

export function childInstructions(params: {
  readonly taskName: string;
  readonly agentPath: string;
  readonly isolation?: 'shared' | 'worktree' | undefined;
  readonly sourceRepoDir?: string | null | undefined;
}): string {
  const workspaceLine =
    params.isolation === 'worktree'
      ? [
          `You are running in an isolated Git worktree checked out from HEAD${params.sourceRepoDir ? ` of \`${params.sourceRepoDir}\`` : ''}.`,
          'Your edits, builds, and tests are isolated from the parent repository and sibling agents;',
          'any uncommitted changes or new commits are preserved in this worktree for the parent to inspect or merge.',
        ].join(' ')
      : 'Use your assigned working directory and its project instructions. Agents that share the project working directory share files directly.';
  const lines: string[] = [
    `You are a subagent running at path \`${params.agentPath}\` (task name: \`${params.taskName}\`).`,
    workspaceLine,
    'Respect your assigned scope and file ownership strictly — never revert edits made by other agents, and adapt cleanly to changes outside your scope.',
    'You can communicate within your conversation tree using `send_message` (use `/root` to message your parent or `/root/<task_name>` for siblings), `list_agents`, and `wait_agent`. Do not attempt to spawn nested subagents.',
    'Complete your delegated task thoroughly, verify what you can within your scope, and return a concise, factual final answer reporting concrete findings, files touched, checks run, and any remaining issues or uncertainty.',
  ];

  return lines.join('\n');
}

export const ROOT_SUBAGENT_GUIDE = [
  'You have multi-agent collaboration tools (you are `/root`) to delegate parallel work and independent reviews:',
  '',
  'When to delegate:',
  '- Proactively delegate when a task naturally splits into multiple independent parallelizable workstreams, or when independent review / cross-verification improves quality.',
  '- Handle simple operations, tightly coupled sequential steps, single-file reads, and conflict-prone edits to the same files directly yourself.',
  '- Always follow explicit owner instructions about whether to use or avoid subagents.',
  '',
  'Workspace & concurrency:',
  '- Subagents inherit your project by default (`isolation: "shared"`). Set `working_dir` to an existing absolute directory for another project. ' +
    'Pass `isolation: "worktree"` on a Git repository to run a subagent in an isolated detached Git worktree (with macOS APFS CoW cache cloning when supported); ' +
    'clean worktrees are removed automatically on completion/cleanup, while worktrees with uncommitted changes or new commits are preserved on disk and reported back to you. ' +
    'Agents sharing a directory share edits directly.',
  `- At most ${SUBAGENT_LIMITS.maxActiveSubagents} subagents may be actively running at once; idle (\`completed\`, \`interrupted\`, \`errored\`) subagents do not consume active slots and remain reusable via \`followup_task\`.`,
  '',
  'Tools (direct model calls only — never call inside `codemode` scripts):',
  '- `spawn_agent({ task_name, message, working_dir?, isolation?, fork_turns?, model?, reasoning_effort? })`: spawn a child at `/root/<task_name>` ' +
    '(`task_name`: lowercase letters, digits, underscores; unique per conversation). ' +
    '`isolation` defaults to `"shared"` or can be `"worktree"` for on-demand Git worktree isolation. ' +
    '`fork_turns` defaults to `"all"` (inherits current effective parent context) or `"none"` (fresh context for independent review). ' +
    '`model` and `reasoning_effort` are optional overrides resolved against configured user models.',
  '- `send_message({ target, message })`: queue a message into an agent\'s mailbox (steers if running; stays queued without waking an idle agent).',
  '- `followup_task({ target, message })`: assign a follow-up task to an existing subagent (cannot target `/root`), reusing its history and model config and starting a new turn if idle.',
  '- `wait_agent({ timeout_ms? })`: wait until your mailbox receives an update (`FINAL_ANSWER` or `MESSAGE`), the turn is aborted, or `timeout_ms` expires (default 30s, min 10s, max 3600s). Updates arrive as mailbox messages in context rather than inside `wait_agent`\'s return value. Completed/errored subagents also automatically wake you if you are idle.',
  '- `interrupt_agent({ target })`: abort a running subagent cleanly (status becomes `interrupted`, reusable via `followup_task`; does not emit a `FINAL_ANSWER`).',
  '- `list_agents({ path_prefix? })`: inspect subagents in this conversation tree and their statuses.',
].join('\n');

export const CHILD_SUBAGENT_GUIDE = [
  'You are a subagent inside a multi-agent conversation tree:',
  '- `send_message({ target, message })`: send a non-waking message to `/root` or a sibling by full path `/root/<task_name>` (delivered promptly if running, or queued if idle).',
  '- `list_agents({ path_prefix? })`: list agents in this conversation tree and their current statuses.',
  '- `wait_agent({ timeout_ms? })`: wait for incoming mailbox messages if coordination with another agent requires waiting.',
  '- These tools are direct model calls only (never call them inside `codemode` scripts).',
  '- Subagent spawning is restricted to `/root`; complete your assigned task directly.',
].join('\n');
