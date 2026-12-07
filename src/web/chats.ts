import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { STATE_DIR } from '../core/worktree.js'
import type { PermissionMode } from './hub.js'

export interface ToolCall {
  id: string
  name: string
  input: unknown
  /** Length of the message text when the tool was called, so text and tools render in order. */
  offset?: number
  result?: string
  isError?: boolean
}

export interface ChatMessage {
  id: string
  role: 'user' | 'hub' | 'member'
  /** Role name for member messages. */
  member?: string
  text: string
  tools?: ToolCall[]
  /** Model that actually answered (hub messages), as reported by the CLI. */
  model?: string
  /** Crew job behind a member message. */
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

export type ChatSummary = Pick<Chat, 'id' | 'title' | 'createdAt' | 'updatedAt'> & { running: boolean }

export const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`

export class ChatStore {
  private dir: string
  constructor(root: string) {
    this.dir = join(root, STATE_DIR, 'chats')
    mkdirSync(this.dir, { recursive: true })
  }

  create(title = '新对话'): Chat {
    const now = new Date().toISOString()
    return this.save({ id: newId('chat'), title, createdAt: now, updatedAt: now, permission: 'acceptEdits', messages: [] })
  }

  save(chat: Chat): Chat {
    chat.updatedAt = new Date().toISOString()
    writeFileSync(join(this.dir, `${chat.id}.json`), JSON.stringify(chat, null, 2))
    return chat
  }

  get(id: string): Chat {
    if (!/^[\w-]+$/.test(id)) throw new Error('无效的对话 ID')
    const p = join(this.dir, `${id}.json`)
    if (!existsSync(p)) throw new Error(`找不到对话 ${id}`)
    return JSON.parse(readFileSync(p, 'utf8'))
  }

  remove(id: string) {
    this.get(id)
    rmSync(join(this.dir, `${id}.json`))
  }

  list(): Chat[] {
    return readdirSync(this.dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => JSON.parse(readFileSync(join(this.dir, f), 'utf8')) as Chat)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }
}
