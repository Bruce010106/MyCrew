import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { git } from './proc.js'

export const STATE_DIR = '.crew'

export async function repoRoot(cwd: string): Promise<string> {
  try {
    return (await git(cwd, ['rev-parse', '--show-toplevel'])).trim()
  } catch {
    throw new Error(`${cwd} 不是 git 仓库：派活需要 git worktree`)
  }
}

async function ensureExcluded(root: string) {
  let common = (await git(root, ['rev-parse', '--git-common-dir'])).trim()
  if (!isAbsolute(common)) common = resolve(root, common)
  const exclude = join(common, 'info', 'exclude')
  mkdirSync(join(common, 'info'), { recursive: true })
  const current = existsSync(exclude) ? readFileSync(exclude, 'utf8') : ''
  if (!current.split('\n').includes(`/${STATE_DIR}/`)) {
    appendFileSync(exclude, `${current && !current.endsWith('\n') ? '\n' : ''}/${STATE_DIR}/\n`)
  }
}

export interface Worktree {
  path: string
  branch: string
  baseSha: string
}

export async function createWorktree(root: string, id: string, base = 'HEAD'): Promise<Worktree> {
  await ensureExcluded(root)
  const baseSha = (await git(root, ['rev-parse', '--verify', `${base}^{commit}`])).trim()
  const path = join(root, STATE_DIR, 'worktrees', id)
  const branch = `crew/${id}`
  await git(root, ['worktree', 'add', '-b', branch, path, baseSha])
  return { path, branch, baseSha }
}

/** Diff of everything in the worktree (committed + uncommitted + untracked) against its base. */
export async function worktreeDiff(path: string, baseSha: string, stat = false): Promise<string> {
  await git(path, ['add', '-A', '-N', '.'])
  return git(path, ['diff', ...(stat ? ['--stat'] : []), baseSha])
}

export async function removeWorktree(root: string, wt: { path: string; branch: string }, deleteBranch: boolean) {
  await git(root, ['worktree', 'remove', '--force', wt.path])
  if (deleteBranch) await git(root, ['branch', '-D', wt.branch])
}
