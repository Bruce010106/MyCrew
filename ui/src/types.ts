export type Access = 'readonly' | 'worktree'
export type PermissionMode = 'acceptEdits' | 'auto' | 'bypassPermissions'

export interface Member {
  role: string
  displayName: string
  avatar?: string
  description?: string
  agent: string
  kind: string
  kindLabel: string
  model?: string
  effort?: string
  access: Access
}

export interface Hub {
  name: string
  kind: string
  kindLabel: string
  model?: string
  effort?: string
}

export interface ToolCall {
  id: string
  name: string
  input: any
  offset?: number
  result?: string
  isError?: boolean
}

export interface ChatMessage {
  id: string
  role: 'user' | 'hub' | 'member'
  member?: string
  text: string
  tools?: ToolCall[]
  model?: string
  jobId?: string
  status: 'streaming' | 'done' | 'error'
  error?: string
  at: string
}

export interface Chat {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  hubSessionId?: string
  permission: PermissionMode
  messages: ChatMessage[]
}

export interface ChatSummary {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  running: boolean
}

export interface JobSummary {
  id: string
  kind: 'ask' | 'dual_plan' | 'dispatch' | 'review'
  role: string
  agent: string
  status: 'queued' | 'running' | 'done' | 'failed'
  createdAt: string
  startedAt?: string
  finishedAt?: string
  branch?: string
  diffStat?: string
  parentId?: string
  error?: string
}

export interface JobDetail {
  job: JobSummary & { result?: string; worktree?: string; prompt: string }
  diff?: string
}

export interface ProjectEntry {
  id: string
  root: string
  name: string
  addedAt: string
  openedAt?: string
  hasConfig?: boolean
  opened?: boolean
  busy?: string[]
}

export interface SystemInfo {
  version: string
  packageRoot: string
  builtAt?: string
  sourceNewer: boolean
  supervised: boolean
  pid: number
  startedAt: string
  busy: string[]
}

export interface AppState {
  project: ProjectEntry
  configPath: string
  root: string
  hub: Hub
  members: Member[]
  chats: ChatSummary[]
  jobs: JobSummary[]
}
