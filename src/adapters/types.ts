export type Access = 'readonly' | 'worktree'

export interface RunRequest {
  prompt: string
  cwd: string
  access: Access
  model?: string
  effort?: string
  system?: string
  resumeId?: string
  timeoutMs: number
  signal?: AbortSignal
}

export interface RunResult {
  text: string
  sessionId?: string
}

export interface Adapter {
  readonly kind: string
  /** Whether this adapter can edit files in a worktree (API-only agents cannot). */
  readonly canWrite: boolean
  /** Whether the agent can read the repository itself (otherwise files are inlined into the prompt). */
  readonly canReadFiles: boolean
  run(req: RunRequest): Promise<RunResult>
}

export class AgentError extends Error {
  constructor(
    message: string,
    readonly detail?: string,
  ) {
    super(message)
  }
}

export function tail(s: string, n = 2000): string {
  return s.length > n ? '…' + s.slice(-n) : s
}
