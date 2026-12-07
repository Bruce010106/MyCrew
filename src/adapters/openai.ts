import type { AgentConfig } from '../core/config.js'
import { AgentError, tail, type Adapter, type RunRequest, type RunResult } from './types.js'

/**
 * Any OpenAI-compatible chat endpoint (DeepSeek, Kimi, Qwen, GLM, local vLLM …).
 * Text-only: suited to advisor / reviewer roles. Files are inlined into the prompt by the caller.
 * Multi-turn resume is not supported (each call is independent).
 */
export class OpenAICompatAdapter implements Adapter {
  readonly kind = 'openai'
  readonly canWrite = false
  readonly canReadFiles = false
  constructor(private cfg: AgentConfig) {}

  async run(req: RunRequest): Promise<RunResult> {
    if (req.access !== 'readonly') throw new AgentError('openai 类 agent 只能用于只读角色（顾问、审查）')
    const baseUrl = (this.cfg.baseUrl ?? 'https://api.openai.com/v1').replace(/\/$/, '')
    const key = this.cfg.apiKeyEnv ? process.env[this.cfg.apiKeyEnv] : undefined
    if (this.cfg.apiKeyEnv && !key) throw new AgentError(`环境变量 ${this.cfg.apiKeyEnv} 未设置`)
    const signal = AbortSignal.any([AbortSignal.timeout(req.timeoutMs), ...(req.signal ? [req.signal] : [])])
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({
        model: req.model,
        messages: [
          ...(req.system ? [{ role: 'system', content: req.system }] : []),
          { role: 'user', content: req.prompt },
        ],
        ...(req.effort ? { reasoning_effort: req.effort } : {}),
      }),
    })
    const body = await res.text()
    if (!res.ok) throw new AgentError(`${baseUrl} 返回 ${res.status}`, tail(body))
    const json = JSON.parse(body) as { choices?: { message?: { content?: string } }[] }
    const text = json.choices?.[0]?.message?.content
    if (!text) throw new AgentError('接口未返回内容', tail(body))
    return { text }
  }
}
