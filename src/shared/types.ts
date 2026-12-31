export type FileStatus = 'M' | 'A' | 'D' | 'R' | 'C' | '?' | 'U'

export interface FileEntry {
  path: string
  oldPath?: string
  status: FileStatus
  additions: number
  deletions: number
}

export type PendingState = '' | 'merge' | 'revert' | 'cherry-pick' | 'rebase'

export interface RepoStatus {
  path: string
  name: string
  head: string
  branch: string
  detached: boolean
  unborn: boolean
  upstream: string | null
  ahead: number
  behind: number
  pending: PendingState
  staged: FileEntry[]
  unstaged: FileEntry[]
}

export interface RecentRepo {
  path: string
  name: string
  lastOpened: number
}

export interface BranchInfo {
  name: string
  current: boolean
  lastCommit: number
  subject: string
}

export interface RemoteBranchInfo {
  fullName: string
  remote: string
  branch: string
  lastCommit: number
  subject: string
}

export interface TagInfo {
  name: string
  lastCommit: number
  subject: string
}

export interface StashEntry {
  ref: string
  message: string
  date: string
}

export interface ConfirmAction {
  key: string
  text: string
  style: 'ghost' | 'primary' | 'danger'
}

export interface ConfirmRequest {
  title: string
  message?: string
  detail?: string
  input?: { placeholder: string; value?: string }
  actions: ConfirmAction[]
}

export interface ConfirmResult {
  key: string
  value?: string
}

export interface CommitRef {
  name: string
  type: 'head' | 'branch' | 'remote' | 'tag'
}

export interface CommitSummary {
  hash: string
  shortHash: string
  author: string
  email: string
  date: string
  subject: string
  body: string
  parents: string[]
  refs: CommitRef[]
}

export interface DirItem {
  name: string
  path: string
  isRepo: boolean
}

export interface DirInfo {
  path: string
  parent: string | null
  name: string
  home: string
  isRepo: boolean
  dirs: DirItem[]
}

export interface CommitFile {
  path: string
  status: FileStatus
  additions: number
  deletions: number
}

export interface CommitDetail extends CommitSummary {
  files: CommitFile[]
}

export interface HeatDay {
  date: string
  count: number
}

export interface WeekStat {
  label: string
  additions: number
  deletions: number
}

export interface ContributorStat {
  name: string
  commits: number
  additions: number
  deletions: number
}

export interface TypeStat {
  type: string
  count: number
  percent: number
}

export interface StatsData {
  overview: { commits: number; contributors: number; files: number; netLines: number }
  heatmap: HeatDay[]
  weeks: WeekStat[]
  contributors: ContributorStat[]
  types: TypeStat[]
}

export type ViewName = 'changes' | 'history' | 'stats' | 'explorer'

export interface StartupData {
  status: RepoStatus | null
  recent: RecentRepo[]
  view: ViewName
  open?: string | null
  dir?: string | null
  tab?: string | null
}

export interface ActionResult {
  ok: boolean
  error?: string
}

export type PrecommitStepId = 'pull' | 'format' | 'lint' | 'typecheck'
export type PrecommitStepStatus = 'running' | 'pass' | 'fail' | 'skip'

export interface PrecommitStep {
  id: PrecommitStepId
  label: string
  command?: string
  status: PrecommitStepStatus
  output?: string
}

export interface PrecommitReport {
  ok: boolean
  steps: PrecommitStep[]
  restaged?: boolean
  restageError?: string
}

export interface OpenResult extends ActionResult {
  status?: RepoStatus
  recent?: RecentRepo[]
}

export type ConflictChoice = 'local' | 'remote' | 'both' | 'smart'

export type ConflictKind = 'text' | 'whole' | 'deleted-local' | 'deleted-remote' | 'binary'

export interface ConflictBlock {
  local: string
  remote: string
  /** diff3 记录的共同祖先内容（仅文本冲突且 Git 写入了祖先段时提供） */
  base?: string
  localMissing: boolean
  remoteMissing: boolean
  /** 本地 / 远端原文中的起始行号（1 起，仅在原文中定位到块内容时给出） */
  localLine?: number
  remoteLine?: number
}

export interface ConflictSegment {
  text?: string
  block?: number
}

export interface ConflictFile {
  path: string
  kind: ConflictKind
  binary: boolean
  blocks: ConflictBlock[]
  /** 文本冲突的完整拼装结构：按序拼接文本段与冲突块，用于结果预览与手动编辑 */
  segments?: ConflictSegment[]
  eol?: string
}

export type ConflictOp = 'pull' | 'merge' | 'revert' | 'cherry' | 'stashpop'

export interface ConflictPayload {
  phase: 'merge' | 'stash'
  op?: ConflictOp
  localLabel: string
  remoteLabel: string
  files: ConflictFile[]
}

export interface FileResolution {
  path: string
  choices: ConflictChoice[]
  /** 手动编辑后的完整文件内容；提供时优先于 choices（仅文本类冲突生效） */
  content?: string
}

export interface CompareFile {
  path: string
  status: FileStatus
  additions: number
  deletions: number
}

export interface BranchCompare {
  base: string
  head: string
  /** head 有而 base 没有的提交数 */
  ahead: number
  /** base 有而 head 没有的提交数 */
  behind: number
  files: CompareFile[]
  /** 无共同祖先时退回两端直接比较 */
  fallback: boolean
  /** 两分支分叉点；无共同历史时为空 */
  mergeBase: string
}

export interface BlameLine {
  line: number
  hash: string
  shortHash: string
  author: string
  date: string
  summary: string
  text: string
  uncommitted: boolean
}

export interface BlameData {
  lines: BlameLine[]
  total: number
  truncated: boolean
  untracked?: boolean
}

export interface PullOutcome extends ActionResult {
  needsResolve?: ConflictPayload
  stashed?: boolean
  warning?: string
  /** false 表示已抓取且本地无需更新 */
  updated?: boolean
  /** 当前分支无上游 / 游离 HEAD / 尚无提交，仅执行了远程抓取 */
  fetchedOnly?: boolean
}

export interface DiffResult {
  text: string
  binary: boolean
  note?: string
  additions: number
  deletions: number
}

/** 工作区文件与指定分支版本的对比结果（旧版本=分支，新版本=工作区） */
export interface FileBranchDiff extends DiffResult {
  additions: number
  deletions: number
  /** 分支最新提交中没有这个文件 */
  branchMissing: boolean
  /** 工作区中没有这个文件（已删除） */
  localMissing: boolean
}

export interface UpdateState {
  status: 'idle' | 'checking' | 'available' | 'downloading' | 'ready'
  version: string
  percent: number
}

export interface UpdateCheckResult {
  status: 'latest' | 'available' | 'downloading' | 'ready' | 'error'
  version?: string
  message?: string
}

export interface GitApi {
  startup(): Promise<StartupData>
  listDir(path: string): Promise<DirInfo>
  listDrives(): Promise<DirItem[]>
  openRepo(path: string): Promise<OpenResult>
  recentRepos(): Promise<RecentRepo[]>
  removeRecent(path: string): Promise<RecentRepo[]>
  cloneRepo(url: string, dir: string): Promise<OpenResult>
  closeRepo(): Promise<void>
  status(): Promise<RepoStatus>
  diffFile(path: string, staged: boolean, untracked?: boolean): Promise<DiffResult>
  stage(paths: string[]): Promise<void>
  unstage(paths: string[]): Promise<void>
  discard(paths: string[]): Promise<void>
  discardAll(): Promise<ActionResult>
  commit(title: string, desc: string): Promise<ActionResult>
  precommitChecks(stagedPaths: string[], skipFormat: boolean): Promise<PrecommitReport>
  onPrecommitProgress(cb: (step: PrecommitStep) => void): void
  pendingAction(): Promise<PullOutcome>
  finishPending(): Promise<ActionResult>
  abortPending(): Promise<ActionResult>
  branches(): Promise<BranchInfo[]>
  remoteBranches(): Promise<RemoteBranchInfo[]>
  tags(): Promise<TagInfo[]>
  switchBranch(name: string): Promise<ActionResult>
  createBranch(name: string): Promise<ActionResult>
  mergeBranch(name: string): Promise<PullOutcome>
  deleteBranch(name: string): Promise<ActionResult>
  checkoutRemote(fullName: string): Promise<ActionResult>
  createTag(name: string): Promise<ActionResult>
  pushTag(name: string): Promise<ActionResult>
  stashes(): Promise<StashEntry[]>
  stashSave(message: string): Promise<ActionResult>
  stashPop(ref: string): Promise<PullOutcome>
  fetch(): Promise<ActionResult>
  pull(): Promise<PullOutcome>
  resolvePull(resolutions: FileResolution[]): Promise<PullOutcome>
  abortPull(): Promise<ActionResult>
  push(): Promise<ActionResult>
  applyHunk(path: string, staged: boolean, patch: string): Promise<ActionResult>
  ignorePaths(paths: string[]): Promise<ActionResult>
  commits(limit?: number, path?: string): Promise<CommitSummary[]>
  files(): Promise<string[]>
  fileCommits(path: string, limit?: number): Promise<CommitSummary[]>
  commitDetail(hash: string): Promise<CommitDetail>
  commitFileDiff(hash: string, path: string): Promise<DiffResult>
  fileAtCommit(hash: string, path: string): Promise<DiffResult>
  blameFile(path: string): Promise<BlameData>
  compareBranches(base: string, head: string): Promise<BranchCompare>
  compareFileDiff(base: string, head: string, path: string, mergeBase?: string): Promise<DiffResult>
  fileBranchDiff(branch: string, path: string): Promise<FileBranchDiff>
  stats(key?: string): Promise<StatsData>
  reveal(path?: string): Promise<void>
  openFile(relPath: string): Promise<void>
  copyText(text: string): Promise<void>
  winMin(): void
  winMax(): void
  winClose(): void
  isMaximized(): Promise<boolean>
  onMaximized(cb: (v: boolean) => void): void
  appVersion(): Promise<string>
  updateState(): Promise<UpdateState>
  onUpdateState(cb: (v: UpdateState) => void): void
  onSecondInstance(cb: (repoPath: string) => void): void
  installUpdate(): void
  downloadUpdate(): void
  checkUpdate(): Promise<UpdateCheckResult>
}