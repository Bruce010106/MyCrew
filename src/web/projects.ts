import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { CONFIG_FILE } from '../core/config.js'

export interface ProjectEntry {
  id: string
  root: string
  name: string
  addedAt: string
  openedAt?: string
}

const TEMPLATE = fileURLToPath(new URL('../../templates/crew.yaml', import.meta.url))

export const projectId = (root: string) => createHash('sha1').update(resolve(root)).digest('hex').slice(0, 10)

/** Where the project list lives: ~/.crew/projects.json (CREW_HOME overrides ~/.crew). */
export function crewHome() {
  return process.env.CREW_HOME ?? join(homedir(), '.crew')
}

export function expandPath(p: string): string {
  const t = p.trim()
  const expanded = t === '~' ? homedir() : t.startsWith('~/') ? join(homedir(), t.slice(2)) : t
  if (!isAbsolute(expanded)) throw new Error('请填写绝对路径（可以用 ~ 开头）')
  return resolve(expanded)
}

export class ProjectRegistry {
  private file: string
  constructor() {
    mkdirSync(crewHome(), { recursive: true })
    this.file = join(crewHome(), 'projects.json')
  }

  list(): ProjectEntry[] {
    if (!existsSync(this.file)) return []
    try {
      const data = JSON.parse(readFileSync(this.file, 'utf8')) as ProjectEntry[]
      return Array.isArray(data) ? data : []
    } catch {
      return []
    }
  }

  private write(list: ProjectEntry[]) {
    writeFileSync(this.file, JSON.stringify(list, null, 2))
  }

  get(id: string): ProjectEntry {
    const p = this.list().find((x) => x.id === id)
    if (!p) throw new Error(`找不到项目 ${id}`)
    return p
  }

  /**
   * Registers a folder. It must already hold crew.yaml unless `init` is set, in which case the
   * template is copied in. Returns the entry (existing or new).
   */
  add(path: string, init = false): ProjectEntry {
    const root = expandPath(path)
    if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`文件夹不存在：${root}`)
    const config = join(root, CONFIG_FILE)
    if (!existsSync(config)) {
      if (!init) throw new NeedsInit(root)
      copyFileSync(TEMPLATE, config)
    }
    const list = this.list()
    const id = projectId(root)
    const found = list.find((x) => x.id === id)
    if (found) return found
    const entry: ProjectEntry = { id, root, name: basename(root), addedAt: new Date().toISOString() }
    this.write([...list, entry])
    return entry
  }

  remove(id: string) {
    this.write(this.list().filter((x) => x.id !== id))
  }

  touch(id: string) {
    const list = this.list()
    const p = list.find((x) => x.id === id)
    if (!p) return
    p.openedAt = new Date().toISOString()
    this.write(list)
  }
}

export class NeedsInit extends Error {
  constructor(readonly root: string) {
    super(`这个文件夹里还没有 ${CONFIG_FILE}`)
  }
}
