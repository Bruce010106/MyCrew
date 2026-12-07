import { useEffect, useState } from 'react'
import { api } from './api'
import { Avatar } from './bits'
import type { AppState } from './types'

interface Catalog {
  models: { id: string; label?: string }[]
  efforts: string[]
  defaultModel?: string
  defaultEffort?: string
}
interface MemberModel {
  key: string
  kind: string
  model?: string
  effort?: string
  inherited: { model?: string; effort?: string }
  catalog: Catalog
}

export const HUB_KEY = '__hub'
const OTHER = '__other'

/** Change one member's (or the hub's) model and effort; saved to crew.yaml and used from the next call. */
export function ModelDialog({
  pid,
  member,
  onClose,
  onSaved,
}: {
  pid: string
  member: { key: string; name: string; avatar?: string; seed: string; kindLabel: string }
  onClose: () => void
  onSaved: (s: AppState) => void
}) {
  const [info, setInfo] = useState<MemberModel>()
  const [error, setError] = useState<string>()
  const [choice, setChoice] = useState('')
  const [custom, setCustom] = useState('')
  const [effort, setEffort] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    api
      .get<Record<string, MemberModel>>(`/p/${pid}/models`)
      .then((all) => {
        const m = all[member.key]
        if (!m) throw new Error('找不到这个成员')
        setInfo(m)
        const known = m.catalog.models.some((x) => x.id === m.model)
        setChoice(!m.model ? '' : known ? m.model : OTHER)
        setCustom(m.model && !known ? m.model : '')
        setEffort(m.effort ?? '')
      })
      .catch((e) => setError(e.message))
  }, [pid, member.key])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const fallbackModel = info?.inherited.model ?? info?.catalog.defaultModel
  const fallbackEffort = info?.inherited.effort ?? info?.catalog.defaultEffort
  const model = choice === OTHER ? custom.trim() : choice

  const save = async () => {
    setSaving(true)
    setError(undefined)
    try {
      onSaved(await api.post<AppState>(`/p/${pid}/members/${member.key}/settings`, { model, effort }))
    } catch (e) {
      setError((e as Error).message)
      setSaving(false)
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-title">
          <Avatar name={member.name} avatar={member.avatar} seed={member.seed} size={30} />
          <div>
            <h3>{member.name} 的模型</h3>
            <div className="dim small">{member.kindLabel} · 保存到 crew.yaml，下一次调用起生效</div>
          </div>
        </div>
        {!info && !error && <div className="dim">读取可选模型…</div>}
        {info && (
          <>
            <label className="field">
              <span>模型</span>
              <select value={choice} onChange={(e) => setChoice(e.target.value)}>
                <option value="">跟随默认{fallbackModel ? `（${fallbackModel}）` : '（CLI 自己的默认）'}</option>
                {info.catalog.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label && m.label !== m.id ? `${m.label} · ${m.id}` : m.id}
                  </option>
                ))}
                <option value={OTHER}>其他（手动填写）…</option>
              </select>
            </label>
            {choice === OTHER && (
              <input autoFocus value={custom} placeholder="模型名，例如 claude-opus-5-5" onChange={(e) => setCustom(e.target.value)} />
            )}
            {info.catalog.efforts.length > 0 && (
              <label className="field">
                <span>思考强度</span>
                <select value={effort} onChange={(e) => setEffort(e.target.value)}>
                  <option value="">跟随默认{fallbackEffort ? `（${fallbackEffort}）` : ''}</option>
                  {info.catalog.efforts.map((x) => (
                    <option key={x} value={x}>
                      {x}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {info.kind === 'agy' && <div className="dim small">Antigravity 的模型名里已经带了档位（如 -medium），思考强度一般保持默认即可。</div>}
          </>
        )}
        {error && <div className="msg-error">{error}</div>}
        <div className="modal-actions">
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" disabled={!info || saving || (choice === OTHER && !custom.trim())} onClick={save}>
            保存
          </button>
        </div>
      </div>
    </div>
  )
}
