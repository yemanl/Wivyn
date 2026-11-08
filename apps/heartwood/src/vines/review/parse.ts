import { REVIEW_LIMITS, type ReviewChange, type ReviewFailure, type ReviewFile } from '@wivyn/accord';

// Git's output read into the review contract. Pure, so each shape is tested on its own.

const CHANGES: Record<string, ReviewChange> = { M: 'modified', T: 'typechange', A: 'added', D: 'deleted', R: 'renamed', C: 'copied' };

/** The branch as `status` reads it; `born` is false before the first commit. */
export type Branch = { branch: string | null; upstream: string | null; ahead: number; behind: number; born: boolean };

/** `git status --porcelain=v2 -z --branch --untracked-files=all`: the branch, and the changed files in Git's order. */
export function parseStatus(raw: string): Branch & { files: ReviewFile[] } {
  const fields = raw.split('\0');
  const branch: Branch = { branch: null, upstream: null, ahead: 0, behind: 0, born: true };
  const files: ReviewFile[] = [];
  const header = (field: string, name: string) => field.startsWith(`# branch.${name} `) ? field.slice(`# branch.${name} `.length) : undefined;
  for (let index = 0; index < fields.length; index++) {
    const field = fields[index]!;
    const oid = header(field, 'oid');
    const head = header(field, 'head');
    const upstream = header(field, 'upstream');
    const ab = header(field, 'ab');
    if (oid !== undefined) branch.born = oid !== '(initial)';
    else if (head !== undefined) branch.branch = head === '(detached)' ? null : head;
    else if (upstream !== undefined) branch.upstream = upstream;
    else if (ab !== undefined) {
      const counts = /^\+(\d+) -(\d+)$/.exec(ab);
      if (counts) { branch.ahead = Number(counts[1]); branch.behind = Number(counts[2]); }
    }
    else if (field.startsWith('1 ')) files.push(changed(field, 8, null));
    // A rename or copy names its source in the next field.
    else if (field.startsWith('2 ')) files.push(changed(field, 9, fields[++index] ?? null));
    else if (field.startsWith('u ')) files.push({ path: pathOf(field, 10), from: null, staged: null, unstaged: 'conflicted' });
    else if (field.startsWith('? ')) files.push({ path: field.slice(2), from: null, staged: null, unstaged: 'untracked' });
  }
  return { ...branch, files };
}

/** The path of an entry that has `tokens` space-separated fields before it; the path itself may hold spaces. */
function pathOf(field: string, tokens: number) {
  let at = 0;
  for (let count = 0; count < tokens; count++) at = field.indexOf(' ', at) + 1;
  return field.slice(at);
}

function changed(field: string, tokens: number, from: string | null): ReviewFile {
  const xy = field.split(' ')[1] ?? '..';
  return { path: pathOf(field, tokens), from, staged: CHANGES[xy[0]!] ?? null, unstaged: CHANGES[xy[1]!] ?? null };
}

/**
 * One file's unified diff in Wivyn's line format: `-N` old lines, `+N` new ones, ` N` context by its new line number,
 * `...` where lines are left out. `binary` when Git found no text to compare. Cut at a line to `REVIEW_LIMITS.diff`.
 */
export function diffOf(unified: string): { diff: string; binary: boolean; truncated: boolean } {
  const lines: string[] = [];
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  let binary = false;
  for (const line of unified.split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      if (lines.length || Math.max(oldLine, newLine) > 1) lines.push('...');
      inHunk = true;
    } else if (!inHunk) {
      binary ||= /^Binary files .* differ$/.test(line) || line.startsWith('GIT binary patch');
    } else if (line.startsWith('+')) lines.push(`+${newLine++} ${line.slice(1)}`);
    else if (line.startsWith('-')) lines.push(`-${oldLine++} ${line.slice(1)}`);
    else if (line.startsWith(' ')) { lines.push(` ${newLine++} ${line.slice(1)}`); oldLine++; }
  }
  const diff = lines.join('\n');
  if (diff.length <= REVIEW_LIMITS.diff) return { diff, binary, truncated: false };
  return { diff: diff.slice(0, diff.lastIndexOf('\n', REVIEW_LIMITS.diff)), binary, truncated: true };
}

/** Git's words for the owner: no hints, no blank lines, at most `REVIEW_LIMITS.detail` characters. */
export function detailOf(output: string) {
  return output.split('\n').map(line => line.trimEnd()).filter(line => line.trim() && !line.startsWith('hint:')).join('\n').slice(0, REVIEW_LIMITS.detail);
}

/** Why `git commit` failed. */
export function commitFailureOf(output: string): ReviewFailure {
  return /Please tell me who you are|unable to auto-detect email address|empty ident name/i.test(output) ? 'identity' : 'failed';
}

/** Why `git push` failed. Credentials come first: a refused login also reads as unable to access. */
export function pushFailureOf(output: string): ReviewFailure {
  if (/Authentication failed|Permission denied|could not read (Username|Password)|terminal prompts disabled|returned error: 40[13]|Host key verification failed|invalid credentials/i.test(output)) return 'auth';
  if (/Could not resolve host|Connection refused|Connection timed out|Network is unreachable|Operation timed out|Failed to connect|Could not read from remote repository/i.test(output)) return 'network';
  if (/\[rejected\]|non-fast-forward|fetch first|Updates were rejected/i.test(output)) return 'rejected';
  return 'failed';
}

/** A drafted commit message as the model replied: without a code fence around it or blank lines at its ends. */
export function draftOf(reply: string) {
  const fenced = /^```[^\n]*\n([\s\S]*?)\n```$/.exec(reply.trim());
  return (fenced ? fenced[1]! : reply).trim().slice(0, REVIEW_LIMITS.message);
}
