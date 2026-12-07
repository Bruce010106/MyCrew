import { spawn } from 'node:child_process'

export interface ProcResult {
  code: number
  stdout: string
  stderr: string
  timedOut: boolean
}

export function run(
  cmd: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv; signal?: AbortSignal; input?: string } = {},
): Promise<ProcResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      stdio: [opts.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      signal: opts.signal,
    })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    if (opts.input !== undefined) child.stdin!.end(opts.input)
    child.stdout!.setEncoding('utf8').on('data', (d: string) => (stdout += d))
    child.stderr!.setEncoding('utf8').on('data', (d: string) => (stderr += d))
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true
          child.kill('SIGTERM')
          setTimeout(() => child.kill('SIGKILL'), 5000).unref()
        }, opts.timeoutMs)
      : undefined
    child.on('error', (err) => {
      if (timer) clearTimeout(timer)
      const e = err as NodeJS.ErrnoException
      reject(e.code === 'ENOENT' ? new Error(`找不到命令 \`${cmd}\`，请先安装或在 crew.yaml 里配置 command`) : err)
    })
    child.on('close', (code) => {
      if (timer) clearTimeout(timer)
      resolvePromise({ code: code ?? -1, stdout, stderr, timedOut })
    })
  })
}

export async function git(cwd: string, args: string[]): Promise<string> {
  const r = await run('git', args, { cwd })
  if (r.code !== 0) throw new Error(`git ${args.join(' ')} 失败: ${r.stderr.trim()}`)
  return r.stdout
}
