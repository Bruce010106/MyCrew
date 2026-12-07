import type { AgentConfig } from '../core/config.js'
import { AgyAdapter, ClaudeAdapter, CodexAdapter, GeminiAdapter } from './cli.js'
import { MockAdapter } from './mock.js'
import { OpenAICompatAdapter } from './openai.js'
import type { Adapter } from './types.js'

export * from './types.js'

export function createAdapter(cfg: AgentConfig): Adapter {
  switch (cfg.kind) {
    case 'claude':
      return new ClaudeAdapter(cfg)
    case 'codex':
      return new CodexAdapter(cfg)
    case 'gemini':
      return new GeminiAdapter(cfg)
    case 'agy':
      return new AgyAdapter(cfg)
    case 'openai':
      return new OpenAICompatAdapter(cfg)
    case 'mock':
      return new MockAdapter()
  }
}
