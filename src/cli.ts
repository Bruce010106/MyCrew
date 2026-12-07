#!/usr/bin/env node
import { copyFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { CONFIG_FILE } from './core/config.js'
import { Crew } from './core/crew.js'
import type { Job } from './core/jobs.js'
import { hubRules } from './core/rules.js'

const HELP = `crew — 让总指挥 agent 按角色调度 Claude / Codex / Gemini / 国产模型

用法：
  crew init                          在当前目录生成 crew.yaml
  crew mcp                           启动 MCP 服务（给 Claude Code 等使用）
  crew ui [--port 4790]              打开团队网页：和总指挥对话，@ 成员参与
  crew team                          查看团队配置
  crew rules                         输出给总指挥的协作规则（可粘贴到 CLAUDE.md）
  crew ask <问题> [--role r] [--file f]...   向只读角色提问
  crew plan <原话> [--background b]  背靠背独立方案（等待完成）
  crew dispatch <任务> [--acceptance a] [--interface i] [--base b] [--role r]
  crew resume <任务ID> <追加指令>
  crew job <任务ID>                   查看任务（含 diff）
  crew jobs                          列出任务
  crew review [--base main] [--cwd dir] [--key k]
  crew cleanup <任务ID> [--delete-branch]
  crew notify-test                   发送一条测试通知

接入 Claude Code：
  claude mcp add crew -- crew mcp`

/** Keeps `crew ui` running: restarts the server when it exits with the restart code (after a rebuild). */
async function superviseUi(port: number) {
  const { spawn } = await import('node:child_process')
  const { RESTART_EXIT_CODE } = await import('./web/server.js')
  const cli = fileURLToPath(import.meta.url)
  let child: import('node:child_process').ChildProcess | undefined
  const start = () => {
    child = spawn(process.execPath, [cli, 'ui', '--port', String(port)], {
      stdio: 'inherit',
      env: { ...process.env, CREW_UI_SUPERVISED: '1' },
    })
    child.on('exit', (code, signal) => {
      if (code === RESTART_EXIT_CODE) {
        console.log('\n正在重启 crew 网页…')
        return start()
      }
      process.exit(signal ? 0 : (code ?? 0))
    })
  }
  const forward = (sig: NodeJS.Signals) => () => child?.kill(sig)
  process.on('SIGINT', forward('SIGINT'))
  process.on('SIGTERM', forward('SIGTERM'))
  start()
}

function print(job: Job, diff?: string) {
  console.log(`[${job.status}] ${job.id}  ${job.role} → ${job.agent}${job.branch ? `  分支 ${job.branch}` : ''}`)
  if (job.error) console.log(`\n失败：${job.error}`)
  if (job.result) console.log(`\n${job.result}`)
  if (job.diffStat) console.log(`\n${job.diffStat}`)
  if (diff) console.log(`\n${diff}`)
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      role: { type: 'string' },
      file: { type: 'string', multiple: true },
      background: { type: 'string' },
      acceptance: { type: 'string' },
      interface: { type: 'string' },
      related: { type: 'string' },
      base: { type: 'string' },
      cwd: { type: 'string' },
      key: { type: 'string' },
      port: { type: 'string' },
      'delete-branch': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  const [cmd, ...rest] = positionals
  const arg = rest.join(' ')

  if (!cmd || values.help) return console.log(HELP)

  if (cmd === 'init') {
    if (existsSync(CONFIG_FILE)) return console.log(`${CONFIG_FILE} 已存在`)
    const tpl = join(dirname(fileURLToPath(import.meta.url)), '..', 'templates', 'crew.yaml')
    copyFileSync(tpl, CONFIG_FILE)
    return console.log(`已生成 ${CONFIG_FILE}。下一步：\n  claude mcp add crew -- crew mcp\n  crew rules >> CLAUDE.md`)
  }

  if (cmd === 'mcp') {
    const { startMcpServer } = await import('./mcp.js')
    return startMcpServer()
  }

  if (cmd === 'ui') {
    const port = Number(values.port ?? 4790)
    // The server runs as a child so it can rebuild crew and restart itself from the page.
    if (process.env.CREW_UI_SUPERVISED !== '1') return superviseUi(port)
    const { startUiServer } = await import('./web/server.js')
    const ui = await startUiServer({ port })
    console.log(`crew 网页已启动：${ui.url}${ui.defaultProject ? `\n默认项目：${ui.defaultProject}` : '\n当前目录没有 crew.yaml，可以在网页里添加项目'}\n按 Ctrl+C 停止`)
    const stop = () => {
      ui.close()
      process.exit(0)
    }
    process.on('SIGINT', stop)
    process.on('SIGTERM', stop)
    return
  }

  const crew = await Crew.open()
  const need = (what: string) => {
    if (!arg) throw new Error(`缺少参数：${what}`)
    return arg
  }

  switch (cmd) {
    case 'team':
      return console.table(crew.team())
    case 'rules':
      return console.log(hubRules(crew.config))
    case 'ask':
      return print(await crew.ask({ question: need('问题'), role: values.role, files: values.file, background: values.background }).done)
    case 'plan': {
      const { done, guide } = crew.dualPlan({ request: need('原话'), background: values.background, role: values.role })
      print(await done)
      return console.log(`\n---\n${guide}`)
    }
    case 'dispatch': {
      const { done } = await crew.dispatch({
        task: need('任务'),
        role: values.role,
        acceptance: values.acceptance,
        interface: values.interface,
        related: values.related,
        base: values.base,
      })
      const job = await done
      return print(job)
    }
    case 'resume': {
      const [id, ...msg] = rest
      if (!id || !msg.length) throw new Error('用法：crew resume <任务ID> <追加指令>')
      return print(await crew.resume(id, msg.join(' ')).done)
    }
    case 'job': {
      const d = await crew.jobDetail(need('任务ID'))
      return print(d.job, d.diff)
    }
    case 'jobs':
      for (const j of crew.jobs.list()) console.log(`${j.id}  ${j.status.padEnd(7)} ${j.kind.padEnd(9)} ${j.role}→${j.agent}  ${j.createdAt}`)
      return
    case 'review': {
      const r = await crew.review({ base: values.base, cwd: values.cwd, key: values.key })
      console.log(JSON.stringify(r, null, 2))
      process.exitCode = r.verdict === 'pass' ? 0 : r.verdict === 'escalated' ? 3 : 2
      return
    }
    case 'cleanup':
      return console.log(await crew.cleanup(need('任务ID'), values['delete-branch']))
    case 'notify-test': {
      const ok = await crew.notify('agent-crew 测试通知', '如果你看到这条消息，说明飞书推送已配置成功。')
      return console.log(ok ? '已发送' : '未配置通知渠道（检查 crew.yaml 的 notify 和对应环境变量）')
    }
    default:
      console.log(HELP)
      process.exitCode = 1
  }
}

main().catch((err) => {
  console.error(`错误：${(err as Error).message}`)
  process.exitCode = 1
})
