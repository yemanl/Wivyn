import type { ReviewChange, ReviewFailure, ReviewFile, ReviewStatus } from '@wivyn/accord';

type Repository = Extract<ReviewStatus, { kind: 'repository' }>;

/** What each change reads as in a file row: one letter and its tone. */
export const CHANGES: Record<ReviewChange, { letter: string; label: string; tone: 'add' | 'change' | 'remove' | 'conflict' }> = {
  added: { letter: 'A', label: '新增', tone: 'add' },
  untracked: { letter: 'U', label: '未跟踪', tone: 'add' },
  modified: { letter: 'M', label: '修改', tone: 'change' },
  renamed: { letter: 'R', label: '重命名', tone: 'change' },
  copied: { letter: 'C', label: '复制', tone: 'change' },
  typechange: { letter: 'T', label: '类型改变', tone: 'change' },
  deleted: { letter: 'D', label: '删除', tone: 'remove' },
  conflicted: { letter: '!', label: '冲突', tone: 'conflict' },
};

/** Why a commit or push did not happen, in the owner's words; Git's own words follow it. */
export const REASONS: Record<ReviewFailure, string> = {
  nothing_staged: '没有暂存的改动。先暂存要提交的文件。',
  conflicted: '还有冲突没有解决。解决并暂存后再提交。',
  identity: 'Git 还不知道提交者是谁。先设置 user.name 和 user.email。',
  detached: '现在不在任何分支上（detached HEAD），没有可以推送的分支。',
  no_remote: '找不到可以推送的远端：这个仓库没有远端，或者有好几个而没有 origin。',
  rejected: '远端有这个分支还没有的提交。先拉取并合并，再推送。',
  auth: '远端没有接受登录。检查凭据或 SSH 密钥。',
  network: '连不上远端。检查网络和远端地址。',
  timeout: '推送一分钟还没有完成，已经停下。',
  failed: 'Git 没有完成这一步。',
};

const ERRORS: Record<string, string> = {
  unknown_path: '文件的状态刚变过，列表已经刷新。',
  nothing_staged: '没有暂存的改动可以起草。',
  no_model: '模型还没配置，没法起草提交信息。',
  draft_failed: '没能起草提交信息，可以再试一次。',
  not_git: '项目目录不在 Git 仓库里。',
  no_project: '这个对话没有项目目录。',
};
export const errorText = (error: unknown) => ERRORS[error instanceof Error ? error.message : ''] ?? 'Git 没有完成这一步，可以再试一次。';

/** The staged files and the work tree's changes, each in Git's order. A file can be in both. */
export const groupsOf = (status: Repository) => ({
  staged: status.files.filter(file => file.staged !== null),
  changes: status.files.filter(file => file.unstaged !== null),
});

/** A path as a row shows it: the file name first, its folder after. */
export function splitPath(path: string) {
  const at = path.lastIndexOf('/');
  return { name: path.slice(at + 1), folder: at === -1 ? '' : path.slice(0, at) };
}

/** Whether there is anything to push: commits ahead of the upstream, or a branch that has none yet. */
export const pushable = (status: Repository) => status.branch !== null && (status.upstream === null || status.ahead > 0);

/** Discarding is undone by nothing; the question names what goes. */
export const discardQuestion = (file: ReviewFile) => file.unstaged === 'untracked' ? '删除这个新文件？' : '丢弃这个文件未暂存的改动？';
