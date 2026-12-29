import type { AgentMode, AgentRole } from '@wivyn/protocol';

const NICKNAMES = [
  'atlas',
  'beacon',
  'cobalt',
  'delta',
  'ember',
  'falcon',
  'grove',
  'harbor',
  'iris',
  'jasper',
  'kepler',
  'lumen',
  'mira',
  'nova',
  'opal',
  'prism',
  'quartz',
  'river',
  'solis',
  'terra',
  'umbra',
  'vega',
  'wren',
  'zephyr',
] as const;

export function pickNickname(usedNicknames: readonly string[]): string {
  const used = new Set(usedNicknames);
  for (const candidate of NICKNAMES) {
    if (!used.has(candidate)) return candidate;
  }
  let suffix = 2;
  while (true) {
    for (const candidate of NICKNAMES) {
      const name = `${candidate}-${suffix}`;
      if (!used.has(name)) return name;
    }
    suffix += 1;
  }
}

export function deriveShortDescription(message: string, role: AgentRole, nickname: string): string {
  const firstLine = message
    .split(/\r?\n/)
    .map(line => line.trim())
    .find(Boolean);
  const candidate = firstLine ?? `${role} (${nickname})`;
  return candidate.length <= 100 ? candidate : `${candidate.slice(0, 97).trimEnd()}...`;
}

/** Codex-parity role instructions for spawned child conversations. */
export function childInstructions(
  role: AgentRole,
  mode: AgentMode,
  isolated: boolean,
): string {
  if (role === 'explorer') {
    return [
      'You are an `explorer` subagent for read-only codebase investigation and specific questions.',
      'Be fast, thorough, and authoritative. Read and search only — never modify files or control processes.',
      'Report exact file paths, line numbers, verified findings, and any remaining uncertainty.',
    ].join(' ');
  }

  const workspace = !isolated
    ? 'No project is attached, so you do not have an isolated workspace; file edits take effect directly.'
    : 'Use relative paths inside your isolated LayerFS workspace. ' +
      (mode === 'dry_run'
        ? 'Changes stay staged on a LayerFS branch for explicit apply or discard by the parent.'
        : 'Non-conflicting changes merge back to the host project when your turn finishes.');

  if (role === 'worker') {
    return [
      'You are a `worker` subagent responsible for focused execution and production changes.',
      'Respect your assigned file/module ownership strictly.',
      'You are not alone in the codebase: other workers may be operating in parallel — never revert edits made by others, and adapt cleanly to changes outside your scope.',
      workspace,
      'Verify your work and report concrete changes, touched files, checks run, and any unfinished items.',
    ].join(' ');
  }

  return [
    'Complete this delegated task autonomously.',
    workspace,
    'Verify the result and report your changes, files touched, and any remaining issues.',
  ].join(' ');
}

export const SUBAGENT_GUIDE = [
  'You have multi-agent tools to delegate parallel exploration and execution work to subagents:',
  '- `spawn_agent({ message, agent_type?, fork_context?, model?, reasoning_effort?, mode? })`: spawn an asynchronous subagent and immediately receive `{ agent_id, nickname }`.',
  '  - `agent_type`: `default` (general working agent), `explorer` (read-only codebase investigation; fast, parallelizable, allowed while planning; reuse via `send_input` for related questions), or `worker` (execution and production changes; assign explicit file/module ownership and remind parallel workers not to revert others\' edits).',
  '  - `fork_context`: default `false` (child starts fresh with only `message`); set `true` to copy sanitized prior user/assistant conversation text (without raw tool payloads) into the child.',
  '  - `model` / `reasoning_effort`: optional overrides resolved strictly against configured subagent model slots (`subagentDefault`, `subagentExplorer`, `subagentWorker`), which can each use any available model configured by the user.. Omit to inherit the role slot or parent model.',
  '  - `mode`: `apply` (default, 3-way auto-merges clean LayerFS workspace edits on completion for project-bound `default`/`worker` agents) or `dry_run` (stages workspace edits on a LayerFS branch for explicit `agent_branch` apply/discard).',
  '- `send_input({ target, message, interrupt? })`: send a follow-up message to an open agent (reusing its history and workspace). Set `interrupt: true` to abort an active turn and redirect immediately; leave `false` to queue behind an active turn.',
  '- `wait_agent({ targets, timeout_ms? })`: wait until any targeted agent reaches a final status (`completed`, `errored`, `shutdown`, `not_found`) or the timeout expires. Completion notifications are also delivered asynchronously.',
  '- `close_agent({ target })`: shut down an agent, release its concurrency slot (at most 6 open agents at once; completed agents remain open until closed), and clean up any LayerFS mount.',
  '- `resume_agent({ id })`: reopen a previously closed (`shutdown`) agent so `send_input` can continue it.',
  '- `agent_branch({ action: "apply" | "discard", branch })`: apply or discard a staged `dry_run` LayerFS branch.',
  'Do not spawn a subagent for a single file you can read directly.',
].join('\n');
