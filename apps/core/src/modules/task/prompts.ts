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
  'You are `/root` and may delegate independent parallel work or independent reviews to subagents:',
  '- Delegate when a task splits into independent parallel workstreams or benefits from fresh-context review (`fork_turns: "none"`). Handle simple lookups, tightly coupled sequential steps, or conflict-prone edits to the same files directly.',
  '- Always follow explicit owner instructions about whether to use or avoid subagents.',
  '- Workspace isolation: `isolation: "shared"` (default) shares project files directly; pass `working_dir` for another directory or `isolation: "worktree"` on a Git repo for an isolated detached worktree (clean worktrees are auto-removed; dirty or committed ones stay on disk and are reported back to you).',
  `- Concurrency & lifecycle: at most ${SUBAGENT_LIMITS.maxActiveSubagents} subagents may run actively at once; idle (\`completed\`, \`interrupted\`, \`errored\`) subagents do not consume slots and remain reusable via \`followup_task\`. Subagent tools are direct model calls only (never call inside \`codemode\`); updates arrive via mailbox messages, and completed/errored subagents wake you when idle.`,
].join('\n');

export const CHILD_SUBAGENT_GUIDE = [
  'You are a subagent inside a multi-agent conversation tree:',
  '- Coordinate via `send_message` (`/root` or sibling `/root/<task_name>`), `list_agents`, and `wait_agent` (direct model calls only; never call inside `codemode`).',
  '- Subagent spawning is restricted to `/root`; complete your assigned task directly.',
].join('\n');
