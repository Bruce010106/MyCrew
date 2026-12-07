import { createHmac } from 'node:crypto'

export interface FeishuCard {
  title: string
  markdown: string
  color?: 'red' | 'orange' | 'green' | 'blue'
}

/** Sends an interactive card to a Feishu custom bot webhook (optional signature secret). */
export async function sendFeishuCard(webhook: string, card: FeishuCard, secret?: string): Promise<void> {
  const signed: Record<string, string> = {}
  if (secret) {
    const timestamp = Math.floor(Date.now() / 1000).toString()
    signed.timestamp = timestamp
    signed.sign = createHmac('sha256', `${timestamp}\n${secret}`).update('').digest('base64')
  }
  const res = await fetch(webhook, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      ...signed,
      msg_type: 'interactive',
      card: {
        header: { title: { tag: 'plain_text', content: card.title }, template: card.color ?? 'blue' },
        elements: [{ tag: 'markdown', content: card.markdown }],
      },
    }),
  })
  const body = (await res.json().catch(() => ({}))) as { code?: number; msg?: string }
  if (!res.ok || (body.code && body.code !== 0)) {
    throw new Error(`飞书推送失败: ${res.status} ${body.msg ?? ''}`)
  }
}
