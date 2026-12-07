import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { Crew } from './core/crew.js'
import { localOps, remoteOps, type CrewOps } from './core/ops.js'

const VERSION = '0.1.0'

function text(s: string) {
  return { content: [{ type: 'text' as const, text: s }] }
}

/** With CREW_HOST_URL set (started by `crew ui`), jobs run in the long-lived web server instead of here. */
async function makeOps(cwd: string): Promise<CrewOps> {
  const host = process.env.CREW_HOST_URL
  if (host) return remoteOps(host, process.env.CREW_HOST_TOKEN ?? '')
  return localOps(await Crew.open(cwd))
}

const wait = (def: number) =>
  z.number().int().min(0).max(1800).default(def).describe('最多等待多少秒；到时未完成就先返回任务 ID，之后用 crew_job 取结果')

export async function startMcpServer(cwd = process.cwd()) {
  const ops = await makeOps(cwd)
  const server = new McpServer({ name: 'agent-crew', version: VERSION })

  server.registerTool(
    'crew_team',
    { description: '查看团队配置（角色、agent、权限）和总指挥应遵循的协作规则', inputSchema: {} },
    async () => text(await ops.team()),
  )

  server.registerTool(
    'crew_ask',
    {
      description: '向只读角色（默认 advisor 军师，或 copywriter 等）提问，只读不改文件。适合出点子、找漏洞、改文案。',
      inputSchema: {
        question: z.string().describe('问题或需求'),
        role: z.string().optional().describe('角色名，默认 advisor'),
        background: z.string().optional().describe('必要背景'),
        files: z.array(z.string()).optional().describe('相关文件路径（相对仓库根目录）'),
        wait_seconds: wait(300),
      },
    },
    async (a) => text(await ops.ask(a)),
  )

  server.registerTool(
    'crew_dual_plan',
    {
      description: '大方案的"背靠背"第二意见：顾问只拿到用户原话和背景，在后台独立出方案。调用后你自己也独立出一份，再用 crew_job 取回合并。',
      inputSchema: {
        request: z.string().describe('用户的原话，不要改写，不要附上你的草稿或倾向'),
        background: z.string().optional().describe('必要的客观背景'),
        role: z.string().optional().describe('默认 advisor'),
      },
    },
    async (a) => text(await ops.dual_plan(a)),
  )

  server.registerTool(
    'crew_dispatch',
    {
      description: '把接口已定死的独立模块派给执行者（默认 worker），在新的 git 工作树里后台完成。小改动不要派，自己做。',
      inputSchema: {
        task: z.string().describe('要做什么，写完整'),
        interface: z.string().optional().describe('已定死的接口约定'),
        acceptance: z.string().optional().describe('验收标准'),
        related: z.string().optional().describe('需要一起修改的同类位置'),
        base: z.string().optional().describe('从哪个提交/分支开工作树，默认当前 HEAD'),
        role: z.string().optional().describe('默认 worker'),
        wait_seconds: wait(0),
      },
    },
    async (a) => text(await ops.dispatch(a)),
  )

  server.registerTool(
    'crew_resume',
    {
      description: '给已完成的派活任务追加指令（同一会话、同一工作树）',
      inputSchema: { job_id: z.string(), message: z.string(), wait_seconds: wait(0) },
    },
    async (a) => text(await ops.resume(a)),
  )

  server.registerTool(
    'crew_job',
    {
      description: '查看任务状态和结果；派活任务完成后附带 diff',
      inputSchema: { job_id: z.string(), wait_seconds: wait(0) },
    },
    async (a) => text(await ops.job(a)),
  )

  server.registerTool(
    'crew_jobs',
    { description: '列出最近的任务', inputSchema: { limit: z.number().int().positive().default(20) } },
    async (a) => text(await ops.jobs(a)),
  )

  server.registerTool(
    'crew_review',
    {
      description: '合并前的审查质量门：问题分 blocking / suggestion 两级，限制轮数，超过轮数自动推送给用户拍板',
      inputSchema: {
        base: z.string().optional().describe('对比的基准分支，默认 crew.yaml 里的 review.base'),
        cwd: z.string().optional().describe('在哪个目录审查（可以是派活的工作树），默认仓库根目录'),
        key: z.string().optional().describe('轮数记账的键，默认当前分支名'),
      },
    },
    async (a) => text(await ops.review(a)),
  )

  server.registerTool(
    'crew_cleanup',
    {
      description: '移除派活任务的工作树（合并后或放弃时）',
      inputSchema: { job_id: z.string(), delete_branch: z.boolean().default(false) },
    },
    async (a) => text(await ops.cleanup(a)),
  )

  await server.connect(new StdioServerTransport())
}
