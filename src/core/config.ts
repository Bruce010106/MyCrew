import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parse } from 'yaml'
import { z } from 'zod'

export const CONFIG_FILE = 'crew.yaml'

const AgentSchema = z.object({
  kind: z.enum(['claude', 'codex', 'gemini', 'agy', 'openai', 'mock']),
  model: z.string().optional(),
  effort: z.string().optional(),
  command: z.string().optional(),
  extraArgs: z.array(z.string()).default([]),
  baseUrl: z.string().optional(),
  apiKeyEnv: z.string().optional(),
})

const RoleSchema = z.object({
  agent: z.string(),
  access: z.enum(['readonly', 'worktree']).default('readonly'),
  model: z.string().optional(),
  effort: z.string().optional(),
  timeoutSec: z.number().int().positive().default(1800),
  instructions: z.string().optional(),
  /** Shown in the web UI and used for @mentions, e.g. 点子王. Defaults to the role name. */
  displayName: z.string().optional(),
  /** Emoji or one character for the avatar. Defaults to the first character of the display name. */
  avatar: z.string().optional(),
  /** One line about what this member is for, shown in the @ menu. */
  description: z.string().optional(),
})

const ReviewSchema = z.object({
  role: z.string().default('reviewer'),
  base: z.string().default('main'),
  maxRounds: z.number().int().positive().default(2),
  sensitivePaths: z.array(z.string()).default([]),
  sensitiveEffort: z.string().optional(),
  maxDiffChars: z.number().int().positive().default(200_000),
  blockingCategories: z
    .array(z.string())
    .default(['算错钱', '丢数据', '越权', '发错消息', '发布事故']),
})

const NotifySchema = z.object({
  feishu: z
    .object({
      webhookEnv: z.string().default('CREW_FEISHU_WEBHOOK'),
      secretEnv: z.string().optional(),
    })
    .optional(),
})

export const ConfigSchema = z.object({
  version: z.literal(1).default(1),
  hub: z.string().default('claude'),
  /** Model and effort for the hub (the agent you chat with in crew ui); default: the hub agent's own. */
  hubModel: z.string().optional(),
  hubEffort: z.string().optional(),
  language: z.string().default('zh'),
  maxParallel: z.number().int().positive().default(3),
  agents: z.record(z.string(), AgentSchema),
  roles: z.record(z.string(), RoleSchema),
  review: ReviewSchema.default(ReviewSchema.parse({})),
  notify: NotifySchema.default({}),
})

export type AgentConfig = z.infer<typeof AgentSchema>
export type RoleConfig = z.infer<typeof RoleSchema>
export type CrewConfig = z.infer<typeof ConfigSchema>

export interface LoadedConfig {
  config: CrewConfig
  path: string
  root: string
}

export function findConfig(start: string): string | undefined {
  if (process.env.CREW_CONFIG) return resolve(process.env.CREW_CONFIG)
  let dir = resolve(start)
  for (;;) {
    const candidate = join(dir, CONFIG_FILE)
    if (existsSync(candidate)) return candidate
    const parent = dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
}

export function loadConfig(start = process.cwd()): LoadedConfig {
  const path = findConfig(start)
  if (!path) throw new Error(`找不到 ${CONFIG_FILE}，先在项目根目录运行 \`crew init\``)
  const config = ConfigSchema.parse(parse(readFileSync(path, 'utf8')) ?? {})
  for (const [name, role] of Object.entries(config.roles)) {
    if (!config.agents[role.agent]) {
      throw new Error(`角色 ${name} 引用了不存在的 agent: ${role.agent}`)
    }
  }
  return { config, path, root: dirname(path) }
}

export function resolveRole(config: CrewConfig, roleName: string) {
  const role = config.roles[roleName]
  if (!role) throw new Error(`未定义角色: ${roleName}（可用: ${Object.keys(config.roles).join(', ')}）`)
  const agent = config.agents[role.agent]!
  return {
    name: roleName,
    role,
    agentName: role.agent,
    agent,
    model: role.model ?? agent.model,
    effort: role.effort ?? agent.effort,
  }
}

export type ResolvedRole = ReturnType<typeof resolveRole>
